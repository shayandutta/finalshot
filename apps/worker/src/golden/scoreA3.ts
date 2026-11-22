/**
 * PHASE 3 scorer (2026-11-22): judge every A3 bake-off image with the SAME judge path the product uses
 * (judgeShot), per idea / shot / arm (klein = today's engine, edit = Qwen-Image-Edit-2511 from the portraits,
 * chain = Qwen edit chained from the previous shot). Free Gemini (the judge chain); never Claude unless both
 * Gemini models are out (then capped by JUDGE_CLAUDE_DAILY_CAP_USD).
 *   pnpm --filter @frameloop/worker exec tsx src/golden/scoreA3.ts --out <bake-off out dir> [--golden <out/golden root>]
 * Per arm: identity (face vs the portrait), samePerson (vs the previous shot of the same arm), action (the plan),
 * gaze, lens (close/medium people), anatomy + photograph (look); judge v14 adds peopleCount (people in frame = planned and
 * nobody repeated; raw people / samePersonRepeated kept per row), sameLight (vs the previous shot of the same arm) and
 * propCount (each hero object the shot plans shown exactly once). A 503 is retried once after 30 s before it counts
 * as an error. Writes <out>/scores.json and scores.md.
 */
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isPropKind, type ShotVerdict } from "@frameloop/shared";
import { createPrisma, loadEnv } from "@frameloop/db";
import { judgeShot, judgeWithRetry, type JudgeInput } from "../continuity/judge";
import { createWorkerLlm } from "../llm";
import { logger } from "../logger";

const argv = process.argv.slice(2);
const flag = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const CHECKS = ["identity", "samePerson", "action", "gaze", "lens", "anatomy", "photograph", "peopleCount", "sameLight", "propCount"] as const;

/** The pass/fail answers of one verdict: the judge's checks plus the counts the gate compares (people, hero objects). */
export function scoreAnswers(v: ShotVerdict, plannedPeople: number): Record<(typeof CHECKS)[number], string> {
  const checks = (v.checks ?? {}) as Record<string, { answer: string } | undefined>;
  const base = Object.fromEntries(CHECKS.map((c) => [c, checks[c]?.answer ?? "n/a"])) as Record<(typeof CHECKS)[number], string>;
  base.peopleCount = v.people === plannedPeople && !v.samePersonRepeated ? "yes" : "no";
  base.propCount = v.objects?.length ? (v.objects.every((o) => o.count === 1) ? "yes" : "no") : "n/a";
  return base;
}
type Spec = { idea: string; run: string; shots: { id: string; images: [string, string, string][]; klein: string; place?: string }[] };

async function main() {
  loadEnv();
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const out = resolve(cwd, flag("out") ?? "out/a3");
  const golden = resolve(cwd, flag("golden") ?? "../../out/golden");
  const prisma = createPrisma();
  const llm = createWorkerLlm(prisma, { ...(process.env as Record<string, string>), MAX_LLM_SPEND_USD: 5 } as never, logger);
  const specs = JSON.parse(await readFile(join(out, "spec.json"), "utf8")) as Spec[];
  const rows: { idea: string; shot: string; arm: string; answers: Record<string, string>; model?: string; people?: number; plannedPeople?: number; samePersonRepeated?: boolean; objects?: ShotVerdict["objects"] }[] = [];
  for (const spec of specs) {
    const run = JSON.parse(await readFile(join(golden, spec.run, spec.idea, "run.json"), "utf8")) as { plan: { characters: { id: string; name: string; description: string }[]; subjects?: { id: string; kind: string; name: string; description: string }[]; locations?: { id: string; description: string }[]; shots: { id: string; action: string; firstFrame: string; camera: string; characterIds: string[]; subjectIds?: string[]; locationId?: string }[] } };
    for (const arm of ["klein", "edit", "chain"]) {
      let previous: Buffer | undefined;
      for (const shot of spec.shots) {
        const file = arm === "klein" ? shot.klein : join(out, spec.idea, arm, `${shot.id}.png`);
        if (!file || !existsSync(file)) continue;
        const plan = run.plan.shots.find((s) => s.id === shot.id);
        const image = await readFile(file);
        const faces = shot.images.filter(([k, p]) => k === "face" && p && existsSync(p));
        const place = shot.images.find(([k, p]) => k === "place" && p && existsSync(p));
        const people = plan?.characterIds.length ?? faces.length;
        // the hero objects the shot plans (text only: the bake-off arms have no object sheets)
        const objects = (run.plan.subjects ?? []).filter((x) => plan?.subjectIds?.includes(x.id) && isPropKind(x.kind)).map((x) => `${x.name}: ${x.description}`);
        // a wide keyframe shows the place: its ground is checked like the gate does (judge v14)
        const ground = plan?.camera === "wide" ? run.plan.locations?.find((l) => l.id === plan.locationId)?.description : undefined;
        try {
          const input: JudgeInput = {
            frames: [image],
            sheets: await Promise.all(faces.map(([, p]) => readFile(p))),
            location: place ? await readFile(place[1]) : undefined,
            characters: run.plan.characters.filter((c) => plan?.characterIds.includes(c.id)).map((c) => `${c.name}: ${c.description}`),
            action: plan?.action ?? "",
            shotPlan: plan?.firstFrame,
            plannedPeople: people,
            ...(previous ? { previousShot: previous } : {}),
            ...(people ? { gaze: "nobody looks into the camera" } : {}),
            ...(people && ["close", "medium", "over_shoulder"].includes(plan?.camera ?? "") ? { lens: true } : {}),
            ...(objects.length ? { objects } : {}),
            ...(ground ? { place: ground } : {}),
          };
          const v = await judgeWithRetry(() => judgeShot(llm, input));
          rows.push({ idea: spec.idea, shot: shot.id, arm, model: v.model, answers: scoreAnswers(v, people), people: v.people, plannedPeople: people, samePersonRepeated: v.samePersonRepeated, ...(v.objects ? { objects: v.objects } : {}) });
        } catch (err) {
          rows.push({ idea: spec.idea, shot: shot.id, arm, answers: { error: (err as Error).message.slice(0, 160) } });
          if (/quota|budget/i.test((err as Error).message)) break;
        }
        previous = image;
      }
    }
  }
  // yes-rate per arm (over the checks that applied), overall and per idea
  const rate = (rs: typeof rows, c: string) => { const a = rs.map((r) => r.answers[c]).filter((x) => x === "yes" || x === "no"); return a.length ? `${a.filter((x) => x === "yes").length}/${a.length}` : "-"; };
  const lines = ["| arm | " + CHECKS.join(" | ") + " |", "|---|" + CHECKS.map(() => "---").join("|") + "|"];
  for (const arm of ["klein", "edit", "chain"]) lines.push(`| ${arm} | ${CHECKS.map((c) => rate(rows.filter((r) => r.arm === arm), c)).join(" | ")} |`);
  lines.push("", "Per idea (identity · samePerson · lens · peopleCount · sameLight · propCount):");
  for (const idea of [...new Set(rows.map((r) => r.idea))]) for (const arm of ["klein", "edit", "chain"]) {
    const rs = rows.filter((r) => r.idea === idea && r.arm === arm);
    if (rs.length) lines.push(`- ${idea} / ${arm}: ${rate(rs, "identity")} · ${rate(rs, "samePerson")} · ${rate(rs, "lens")} · ${rate(rs, "peopleCount")} · ${rate(rs, "sameLight")} · ${rate(rs, "propCount")}`);
  }
  const models = [...new Set(rows.map((r) => r.model).filter(Boolean))];
  lines.push("", `judged by: ${models.join(", ") || "NOT MEASURED"} · errors: ${rows.filter((r) => r.answers.error).length}`);
  await writeFile(join(out, "scores.json"), JSON.stringify(rows, null, 2));
  await writeFile(join(out, "scores.md"), lines.join("\n") + "\n");
  console.log(lines.join("\n"));
  await prisma.$disconnect();
}
// run only as a script (the tests import the helpers)
if (process.argv[1] && /scoreA3\.[tj]s$/.test(process.argv[1])) void main();
