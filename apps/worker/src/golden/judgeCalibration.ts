/**
 * Judge fallback calibration (2026-11-22, Gemini quota blocker): can a Claude model stand in for the
 * Gemini flash judge when the free quota is out?
 *   pnpm --filter @frameloop/worker exec tsx src/golden/judgeCalibration.ts [--n 14] [--skip-lite]
 * Reference: the STORED flash verdicts of the n most recent keyframes flash judged (no new flash calls).
 * Candidates re-judge the same images through the same path the worker uses (gateKeyframe, real parents):
 * flash-lite (today's Gemini fallback) and claude-haiku-5-5 / claude-sonnet-5-5. Agreement = share of
 * yes/no/n-a answers equal to flash's, over the checks both answered. A Claude judge qualifies as the
 * fallback only if its agreement >= flash-lite's. Relative to flash, not ground truth (no labelled set).
 * Claude spend goes to the ledger and stops at the daily cap.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createPrisma, createStorage, loadEnv } from "@frameloop/db";
import { appendClaudeSpend, claudeSpentUsd, ClaudeTransport, createTransport, LlmClient, type LlmTransport } from "@frameloop/llm";
import { gateKeyframe } from "../generation/keyframeGate";
import { logger } from "../logger";

const argv = process.argv.slice(2);
const N = Number(argv[argv.indexOf("--n") + 1] ?? 14) || 14;
const CAP = Number(process.env.CLAUDE_MAX_USD ?? 8);

/** Pin every call of a transport to one model (the gate passes the project's judge model). */
const pinned = (t: LlmTransport, model: string): LlmTransport => ({ name: `${t.name}:${model}`, complete: (r) => t.complete({ ...r, model }) });

async function main() {
  loadEnv();
  const prisma = createPrisma();
  const storage = createStorage(process.env as never);
  const jobs = await prisma.job.findMany({
    where: { kind: "generation", status: "succeeded", node: { type: "shot_keyframe", outputKey: { not: null } } },
    orderBy: { finishedAt: "desc" }, take: 400, include: { node: true },
  });
  type Verdict = { model?: string; checks?: Record<string, { answer: string }> };
  type Tally = { same: number; total: number; errors: number; per: Record<string, { same: number; total: number }> };
  const items = jobs
    .map((j) => ({ job: j, last: ((j.request as { gate?: Verdict[] } | null)?.gate ?? []).filter((g) => g.model === "gemini-3.5-flash" && g.checks).at(-1) }))
    .filter((x) => x.last)
    .slice(0, N);
  console.log(`${items.length} keyframes with a stored flash verdict`);
  const parentsOf = async (id: string) => (await prisma.edge.findMany({ where: { toNodeId: id }, include: { from: true } })).map((e) => e.from);

  const gemini = createTransport({ ...(process.env as Record<string, string>), LLM_PROVIDER: "gemini", LLM_PLANNER: "gemini" } as never);
  const claude = (model: string) => new ClaudeTransport({ model, effort: "low", onSpend: (s) => appendClaudeSpend(s), capUsd: CAP, spentUsd: () => claudeSpentUsd() });
  const judges: [string, LlmTransport][] = [
    ...(argv.includes("--skip-lite") ? [] : [["gemini-3.5-flash-lite", pinned(gemini, "gemini-3.5-flash-lite")] as [string, LlmTransport]]),
    ["claude-haiku-5-5", claude("claude-haiku-5-5")],
    ["claude-sonnet-5-5", claude("claude-sonnet-5-5")],
  ];
  const results: Record<string, Tally> = {};
  for (const [name, transport] of judges) {
    const llm = new LlmClient(transport);
    const deps = { prisma, storage, llm, logger } as never;
    const r: Tally = (results[name] = { same: 0, total: 0, errors: 0, per: {} });
    for (const it of items) {
      try {
        const g = await gateKeyframe(deps, { node: it.job.node, parents: await parentsOf(it.job.nodeId), image: await storage.get(it.job.node.outputKey!), projectId: it.job.projectId });
        for (const [k, ref] of Object.entries(it.last!.checks!)) {
          const mine = (g.verdict.checks as Record<string, { answer: string }> | undefined)?.[k];
          if (!mine) continue;
          r.total++; (r.per[k] ??= { same: 0, total: 0 }).total++;
          if (mine.answer === ref.answer) { r.same++; r.per[k]!.same++; }
        }
      } catch (err) {
        r.errors++;
        console.log(`  ${name}: ${(err as Error).message.slice(0, 160)}`);
        if (/budget|quota/i.test((err as Error).message)) break;
      }
    }
    console.log(`${name}: ${r.total ? ((100 * r.same) / r.total).toFixed(1) : "-"}% of ${r.total} answers agree with flash (${r.errors} errors)`);
  }
  const lite = results["gemini-3.5-flash-lite"];
  const bar = lite && lite.total ? lite.same / lite.total : null;
  const report = {
    date: new Date().toISOString(), n: items.length, reference: "stored gemini-3.5-flash verdicts", bar: bar === null ? "NOT MEASURED (flash-lite unavailable)" : `${(bar * 100).toFixed(1)}% (flash-lite)`,
    judges: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, { agreement: v.total ? Math.round((1000 * v.same) / v.total) / 10 : null, answers: v.total, errors: v.errors, per: Object.fromEntries(Object.entries(v.per).map(([c, p]) => [c, `${p.same}/${p.total}`])) }])),
    qualifies: Object.fromEntries(Object.entries(results).filter(([k]) => k.startsWith("claude")).map(([k, v]) => [k, bar !== null && v.total > 0 && v.same / v.total >= bar])),
  };
  const dir = join(process.cwd(), "../../out/golden/calibration", `claude-judge-${report.date.replace(/[:.]/g, "-")}`);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  console.log(`report: ${dir}/report.json`);
  await prisma.$disconnect();
}
void main();
