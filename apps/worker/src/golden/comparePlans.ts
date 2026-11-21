/**
 * Planner A/B (2026-11-22): compare two plan-only golden runs idea by idea.
 *   pnpm --filter @frameloop/worker exec tsx src/golden/comparePlans.ts --a <gemini run dir> --b <claude run dir> [--film] [--show id1,id2,id3] [--out file.md]
 * Per plan: failed or not; repairs (planner calls beyond the first, from LlmCall); rule violations under
 * TODAY's checks for both sides (plan rules, shot count, footwear, user verbs kept, direction verbs, the
 * golden idea's camera/action locks); $ per plan (LlmCall cost: Gemini free tier = $0); with --film, the
 * A2.5 film check on the plan TEXT (no keyframes), same Gemini judge for both sides.
 */
import { readFile, writeFile } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createPrisma } from "@frameloop/db";
import { checkActionLocks, checkDirections, checkFootwear, checkShotList, checkTargetLength, structureShotCount, verbInText, type ShotList } from "@frameloop/shared";
import { judgeFilm } from "../continuity/judge";
import { evalLlm } from "../evals/common";
import type { RunRecord } from "./types";

const argv = process.argv.slice(2);
const flag = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const has = (n: string) => argv.includes(`--${n}`);
const cwd = process.env.INIT_CWD ?? process.cwd();

interface Row { id: string; failed: string | null; shots: number; repairs: number | null; violations: string[]; usd: number | null; film?: string }

async function load(dir: string): Promise<Map<string, RunRecord>> {
  const out = new Map<string, RunRecord>();
  for (const id of readdirSync(dir)) {
    const f = join(dir, id, "run.json");
    if (existsSync(f)) out.set(id, JSON.parse(await readFile(f, "utf8")) as RunRecord);
  }
  return out;
}

function violations(run: RunRecord): string[] {
  const plan = run.plan as unknown as ShotList | null;
  if (!plan) return [];
  const v: string[] = [];
  v.push(...checkShotList(plan, { story: true }));
  const ref = (run.idea as { referenceVideo?: { role: string } }).referenceVideo;
  // a structure reference sets the count; else the 3-5 s rule (Wan clips: 5 s)
  const range = ref?.role === "structure" ? (() => { const n = structureShotCount((run as { galleryShots?: unknown[] }).galleryShots?.length ?? plan.shots.length, run.idea.durationSec, 5); return { min: n, max: n }; })() : undefined;
  v.push(...checkTargetLength(plan, run.idea.durationSec, 5, range));
  v.push(...checkFootwear(plan, run.idea.text));
  v.push(...checkActionLocks(plan));
  v.push(...checkDirections(plan));
  const text = plan.shots.map((s) => `${s.action} ${s.firstFrame} ${s.cameraMoveText ?? ""} ${s.framingText ?? ""}`).join(" ");
  for (const a of (run.idea.locks.actions ?? []) as string[]) if (!verbInText(a, text)) v.push(`golden action lock "${a}" not in the plan`);
  for (const c of (run.idea.locks.camera ?? []) as string[]) if (!text.toLowerCase().includes(c.toLowerCase())) v.push(`golden camera lock "${c}" not verbatim`);
  return v;
}

async function main() {
  const a = resolve(cwd, flag("a") ?? ""), b = resolve(cwd, flag("b") ?? "");
  const prisma = createPrisma();
  const runs = [await load(a), await load(b)];
  const ids = [...new Set([...runs[0]!.keys(), ...runs[1]!.keys()])].sort();
  const llm = has("film") ? evalLlm().llm : null;
  const rows: Row[][] = [[], []];
  for (const [side, set] of runs.entries()) {
    for (const id of ids) {
      const run = set.get(id);
      if (!run) continue;
      const calls = run.projectId ? await prisma.llmCall.findMany({ where: { projectId: run.projectId, purpose: { in: ["story", "script", "shotlist", "refselect"] } }, select: { purpose: true, costUsd: true } }) : [];
      const shotlistCalls = calls.filter((c) => c.purpose === "shotlist").length;
      let film: string | undefined;
      if (llm && run.plan) {
        const p = run.plan as unknown as ShotList;
        const v = await judgeFilm(llm, { title: p.title, beats: p.beats ?? [], shots: p.shots.map((s) => ({ id: s.id, beatId: s.beatId, action: s.action, camera: s.camera })), keyframes: [] }).catch(() => null);
        film = v ? `${4 - v.problems.length}/4` : "error";
      }
      rows[side]!.push({
        id, failed: run.plan ? null : (run.error ?? run.status), shots: run.plan?.shots.length ?? 0,
        repairs: run.projectId ? Math.max(0, shotlistCalls - 1) : null, violations: violations(run),
        usd: run.projectId ? calls.reduce((s, c) => s + Number(c.costUsd ?? 0), 0) : null, ...(film ? { film } : {}),
      });
    }
  }
  const [A, B] = rows;
  const sum = (r: Row[]) => ({
    plans: r.length, failed: r.filter((x) => x.failed).length,
    repairs: r.filter((x) => !x.failed && x.repairs !== null).reduce((s, x) => s + x.repairs!, 0) / Math.max(1, r.filter((x) => !x.failed).length),
    violations: r.reduce((s, x) => s + x.violations.length, 0),
    usd: r.reduce((s, x) => s + (x.usd ?? 0), 0),
    film: r.filter((x) => x.film && x.film !== "error").map((x) => Number(x.film!.split("/")[0])).reduce((s, n, _, l) => s + n / (4 * l.length), 0),
  });
  const [sa, sb] = [sum(A!), sum(B!)];
  const lines = [
    `# Planner A/B: ${a.split("/").pop()} (A) vs ${b.split("/").pop()} (B)`, "",
    "| | A | B |", "|---|---|---|",
    `| plans | ${sa.plans} | ${sb.plans} |`,
    `| plans failed | ${sa.failed} | ${sb.failed} |`,
    `| repairs per plan (planned ones) | ${sa.repairs.toFixed(2)} | ${sb.repairs.toFixed(2)} |`,
    `| rule violations (today's checks) | ${sa.violations} | ${sb.violations} |`,
    `| $ total (LlmCall) | ${sa.usd.toFixed(4)} | ${sb.usd.toFixed(4)} |`,
    `| $ per plan | ${(sa.usd / Math.max(1, sa.plans)).toFixed(4)} | ${(sb.usd / Math.max(1, sb.plans)).toFixed(4)} |`,
    ...(llm ? [`| film check on plan text (pass rate) | ${(sa.film * 100).toFixed(0)}% | ${(sb.film * 100).toFixed(0)}% |`] : ["| film check on plan text | NOT MEASURED (run with --film) | NOT MEASURED |"]),
    "", "## Per idea", "", "| idea | A failed | A shots | A repairs | A violations | B failed | B shots | B repairs | B violations |", "|---|---|---|---|---|---|---|---|---|",
    ...ids.map((id) => {
      const x = A!.find((r) => r.id === id), y = B!.find((r) => r.id === id);
      const c = (r?: Row) => r ? `${r.failed ? "FAILED" : "-"} | ${r.shots} | ${r.repairs ?? "?"} | ${r.violations.length}` : "- | - | - | -";
      return `| ${id} | ${c(x)} | ${c(y)} |`;
    }),
    "", "## Violations", "",
    ...ids.flatMap((id) => [A!.find((r) => r.id === id), B!.find((r) => r.id === id)].map((r, i) => r?.violations.length ? `- ${["A", "B"][i]} ${id}: ${r.violations.join(" · ")}` : "").filter(Boolean)),
  ];
  for (const id of (flag("show") ?? "").split(",").filter(Boolean)) {
    lines.push("", `## Side by side: ${id}`, "");
    for (const [i, set] of runs.entries()) {
      const p = set.get(id)?.plan as unknown as ShotList | undefined;
      lines.push(`### ${["A", "B"][i]}: ${p?.title ?? "no plan"}`, "");
      for (const s of p?.shots ?? []) lines.push(`- **${s.id}** ${s.camera}/${s.angle} · ${s.durationSec}s · ${s.action}`, `  - first frame: ${s.firstFrame}`);
      lines.push("");
    }
  }
  const md = lines.join("\n");
  if (flag("out")) await writeFile(resolve(cwd, flag("out")!), md);
  console.log(md);
  await prisma.$disconnect();
}
void main();
