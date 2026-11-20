import { createPrisma, createStorage, loadEnv, type PrismaClient } from "@frameloop/db";
import { QuotaExceededError } from "@frameloop/llm";
import { findUp } from "@frameloop/providers";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { gateKeyframe } from "../generation/keyframeGate";
import { createWorkerLlm } from "../llm";
import { logger } from "../logger";
import { GOLDEN_DIR, type RunRecord } from "./types";

/**
 * pnpm golden:calibrate (ROADMAP §3, judge choice): can flash-lite stand in for flash as the
 * golden judge? Every image that already has a verdict from one model is judged again by the
 * other through the SAME path the worker uses (gateKeyframe, real parents from the DB), and the
 * two verdicts are compared per check. Free tier only.
 *
 *   pnpm golden:calibrate              flash-verdict images -> re-judge with flash-lite (now)
 *   pnpm golden:calibrate --flash 15   up to N queued flash-lite verdicts -> re-judge with flash
 *                                      (flash: 20 free requests/day; run when its quota allows)
 *
 * Pairs accumulate in out/golden/calibration/pairs.json; each run writes a report folder.
 * Shot match: the old verdicts have no shot-match score. When the new shot-match judge lands,
 * add its field to CHECKS (and to `pick`) and re-run: pairs are re-scored from stored verdicts.
 */
const argv = process.argv.slice(2);
const flagVal = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const OUT = join(findUp("out") ?? resolve(process.cwd(), "../../out"), "golden");
const CAL = join(OUT, "calibration");
const FLASH = process.env.GEMINI_VISION_MODEL || "gemini-3.5-flash";
const LITE = process.env.GEMINI_JUDGE_FALLBACK_MODEL || "gemini-3.5-flash-lite";
// judge v3 (yes/no with reasons): the 0-10 criteria were uninformative on both models (2026-11-21)
const V3_CHECKS = ["photograph", "peopleCount", "cameraSize", "action", "setting", "identity", "outfit", "anatomy"] as const;

interface Verdict { model: string; score?: string; medium?: string; people?: number; samePersonRepeated?: boolean; reason?: string; interior?: boolean; checks?: Record<string, { answer: string; reason: string }> }
interface Pair {
  key: string; // jobId, or "setting:<image path>"
  kind: "image" | "setting";
  type: string; // character_sheet | location_ref | shot_keyframe | setting
  image: string; // path of the image in a golden run folder
  flash?: Verdict | { setting: string };
  lite?: Verdict | { setting: string };
}
interface Pending { key: string; kind: "image" | "setting"; type: string; image: string; jobId?: string; nodeId?: string; outputKey?: string; projectId?: string; lite: Verdict | { setting: string } }

/** One check: does flash-lite say the same as flash? v3 answers only count when both verdicts are v3 (have checks). */
const CHECKS: { id: string; kinds: Pair["kind"][]; get: (v: Verdict & { setting?: string }) => unknown; same?: (a: unknown, b: unknown) => boolean }[] = [
  { id: "medium", kinds: ["image"], get: (v) => (v.medium === "photograph" ? "photograph" : v.medium ?? "?") },
  { id: "people", kinds: ["image"], get: (v) => v.people },
  { id: "samePersonRepeated", kinds: ["image"], get: (v) => v.samePersonRepeated ?? false },
  { id: "score", kinds: ["image"], get: (v) => v.score },
  { id: "interior", kinds: ["image"], get: (v) => v.interior },
  ...V3_CHECKS.map((c) => ({ id: `check.${c}`, kinds: ["image"] as Pair["kind"][], get: (v: Verdict) => v.checks?.[c]?.answer })),
  { id: "shotMatch (cameraSize+action)", kinds: ["image"], get: (v) => (v.checks?.cameraSize && v.checks?.action ? `${v.checks.cameraSize.answer}/${v.checks.action.answer}` : undefined) },
  { id: "indoorOutdoor", kinds: ["setting"], get: (v) => v.setting },
];

const pick = (v: Record<string, unknown>): Verdict => ({
  model: String(v.model ?? "?"), score: v.score as string, medium: v.medium as string, people: v.people as number,
  samePersonRepeated: v.samePersonRepeated as boolean, reason: v.reason as string, interior: v.interior as boolean | undefined,
  checks: v.checks as Verdict["checks"],
});

async function runFolders(): Promise<string[]> {
  const out: string[] = [];
  const scan = async (root: string) => {
    if (!existsSync(root)) return;
    for (const run of await readdir(root, { withFileTypes: true })) {
      if (!run.isDirectory() || run.name === "calibration") continue;
      const dir = join(root, run.name);
      if (existsSync(join(dir, "run.json"))) out.push(dir);
      else for (const idea of await readdir(dir, { withFileTypes: true })) if (idea.isDirectory() && existsSync(join(dir, idea.name, "run.json"))) out.push(join(dir, idea.name));
    }
  };
  await scan(OUT);
  await scan(join(GOLDEN_DIR, "fixtures"));
  return out;
}

/** Every stored verdict, keyed by job (an image judged in several run folders counts once). */
async function collect(prisma: PrismaClient) {
  const byKey = new Map<string, Pending & { verdictModel: string }>();
  for (const dir of await runFolders()) {
    const r = JSON.parse(await readFile(join(dir, "run.json"), "utf8")) as RunRecord;
    for (const j of r.jobs) {
      const gate = (j.request?.gate as Record<string, unknown>[] | undefined) ?? [];
      if (!gate.length || byKey.has(j.id)) continue;
      const node = r.nodes.find((n) => n.id === j.nodeId);
      const row = await prisma.job.findUnique({ where: { id: j.id }, select: { outputKey: true, projectId: true } });
      const v = pick(gate[gate.length - 1]!);
      byKey.set(j.id, { key: j.id, kind: "image", type: j.type, image: node?.file ? join(dir, node.file) : "", jobId: j.id, nodeId: j.nodeId, outputKey: row?.outputKey ?? undefined, projectId: row?.projectId, lite: v, verdictModel: v.model });
    }
    // indoor/outdoor answers in run.json came from the text model (flash-lite)
    for (const [file, setting] of Object.entries(r.settingVerdicts ?? {})) {
      const key = `setting:${join(dir, file)}`;
      if (!byKey.has(key)) byKey.set(key, { key, kind: "setting", type: "setting", image: join(dir, file), lite: { setting }, verdictModel: LITE });
    }
  }
  return [...byKey.values()];
}

async function loadPairs(): Promise<Pair[]> {
  const f = join(CAL, "pairs.json");
  return existsSync(f) ? (JSON.parse(await readFile(f, "utf8")) as Pair[]) : [];
}

function report(pairs: Pair[]) {
  const lines: string[] = [];
  const rows: { id: string; n: number; agree: number }[] = [];
  const disagreements: string[] = [];
  for (const c of CHECKS) {
    let n = 0, agree = 0;
    for (const p of pairs) {
      if (!c.kinds.includes(p.kind) || !p.flash || !p.lite) continue;
      const a = c.get(p.flash as never), b = c.get(p.lite as never);
      if (a === undefined || b === undefined) continue;
      n++;
      const ok = c.same ? c.same(a, b) : a === b;
      if (ok) agree++;
      else disagreements.push(`- ${c.id} · ${p.type} · flash ${JSON.stringify(a)} vs flash-lite ${JSON.stringify(b)} · ${p.image}${p.kind === "image" ? `\n  - flash: ${(p.flash as Verdict).reason ?? ""}\n  - flash-lite: ${(p.lite as Verdict).reason ?? ""}` : ""}`);
    }
    rows.push({ id: c.id, n, agree });
  }
  lines.push(`# Judge calibration: ${FLASH} vs ${LITE}`, "", `${pairs.filter((p) => p.flash && p.lite).length} complete pairs (${pairs.filter((p) => p.kind === "image" && p.flash && p.lite).length} images, ${pairs.filter((p) => p.kind === "setting" && p.flash && p.lite).length} indoor/outdoor).`, "",
    "| check | n | agree | % |", "|---|---|---|---|",
    ...rows.map((r) => `| ${r.id} | ${r.n} | ${r.agree} | ${r.n ? Math.round((r.agree / r.n) * 100) : "–"} |`),
    "", "Judge v3: yes/no answers per check; a check counts only when both verdicts answered it (v3). Old 0-10 criteria are no longer compared.",
    "", "## Disagreements", "", ...(disagreements.length ? disagreements : ["(none)"]));
  return { md: lines.join("\n") + "\n", rows };
}

async function main() {
  loadEnv();
  if (process.env.LLM_PROVIDER !== "gemini") throw new Error("needs LLM_PROVIDER=gemini");
  const flashN = argv.includes("--flash") ? Number(flagVal("flash") ?? 15) : 0;
  const prisma = createPrisma();
  const storage = createStorage(process.env as never);
  const judgeWith = (model: string) => createWorkerLlm(prisma, { ...(process.env as Record<string, string>), LLM_PROVIDER: "gemini", GEMINI_VISION_MODEL: model, JUDGE_ON_QUOTA: "wait", MAX_LLM_SPEND_USD: 100 } as never, logger);
  const pairs = await loadPairs();
  const byKey = new Map(pairs.map((p) => [p.key, p]));
  const all = await collect(prisma);

  const target = flashN ? FLASH : LITE;
  // flash-lite now: images flash already judged; --flash: images and settings flash-lite judged
  const todo = all.filter((x) => (flashN ? x.verdictModel !== FLASH : x.verdictModel === FLASH))
    .filter((x) => { const p = byKey.get(x.key); return !(flashN ? p?.flash : p?.lite); })
    .slice(0, flashN || Infinity);
  const queue = all.filter((x) => x.verdictModel !== FLASH && !byKey.get(x.key)?.flash);
  console.log(`calibration: ${todo.length} images to judge with ${target}; ${queue.length} flash-lite verdicts waiting for flash`);

  const llm = judgeWith(target);
  let done = 0;
  for (const x of todo) {
    const pair: Pair = byKey.get(x.key) ?? { key: x.key, kind: x.kind, type: x.type, image: x.image };
    // the stored verdict goes on its own side
    if (x.verdictModel === FLASH) pair.flash = x.lite; else pair.lite = x.lite;
    try {
      if (x.kind === "image") {
        const node = x.nodeId ? await prisma.node.findUnique({ where: { id: x.nodeId } }) : null;
        if (!node || !x.outputKey) { console.log(`  skip ${x.key}: node or output gone`); continue; }
        const parents = (await prisma.edge.findMany({ where: { toNodeId: node.id }, include: { from: true } })).map((e) => e.from);
        const g = await gateKeyframe({ prisma, storage, llm, logger } as never, { node, parents, image: await storage.get(x.outputKey), projectId: node.projectId });
        const v = pick(g.verdict as never);
        if (flashN) pair.flash = v; else pair.lite = v;
      } else {
        if (!flashN) continue;
        const { value } = await llm.structured(z.object({ setting: z.enum(["indoor", "outdoor", "unclear"]) }), {
          purpose: "continuity", // routes to the vision model (flash with --flash)
          system: "You classify photographs. Answer only from what is visible.",
          prompt: "Is this scene indoors (inside a room, building or vehicle, even if a window shows the outside) or outdoors (open air)? Answer indoor, outdoor or unclear.",
          images: [{ mimeType: "image/png", data: await readFile(x.image) }],
        });
        pair.flash = { setting: value.setting };
      }
      byKey.set(x.key, pair);
      done++;
      process.stdout.write(`\r  judged ${done}/${todo.length}`);
    } catch (err) {
      const quota = err instanceof QuotaExceededError || /quota/i.test((err as Error).message);
      console.log(`\n  ${quota ? "quota reached" : "error"} at ${x.key}: ${(err as Error).message.slice(0, 160)}`);
      if (quota) break;
    }
  }
  console.log("");

  const merged = [...byKey.values()];
  await mkdir(CAL, { recursive: true });
  await writeFile(join(CAL, "pairs.json"), JSON.stringify(merged, null, 2));
  await writeFile(join(CAL, "calibrate-pending.json"), JSON.stringify(queue.filter((x) => !byKey.get(x.key)?.flash).map(({ verdictModel: _, ...p }) => p), null, 2));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = join(CAL, stamp);
  await mkdir(dir, { recursive: true });
  const { md, rows } = report(merged);
  await writeFile(join(dir, "report.md"), md);
  await writeFile(join(dir, "pairs.json"), JSON.stringify(merged.filter((p) => p.flash && p.lite), null, 2));
  for (const r of rows) console.log(`  ${r.id.padEnd(20)} n=${String(r.n).padEnd(3)} agree ${r.n ? Math.round((r.agree / r.n) * 100) : "–"}%`);
  console.log(`report: ${join(dir, "report.md")}`);
  await prisma.$disconnect();
}

main().catch((err) => { console.error((err as Error).message); process.exitCode = 1; });
