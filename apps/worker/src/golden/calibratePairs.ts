import { createPrisma, createStorage, loadEnv } from "@frameloop/db";
import { findUp } from "@frameloop/providers";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { gateKeyframe } from "../generation/keyframeGate";
import { createWorkerLlm } from "../llm";
import { logger } from "../logger";
import { keepAwake } from "./net";

/**
 * pnpm golden:calibrate-pairs [--n 14] (A2.5, quota): before judging 2 keyframes per call, judge
 * the same images one per call and two per call (same model, same gate path) and compare every
 * answer. Pairs are switched on (evals/judge/pairs.json) only if they agree with single judging on
 * at least 95% of answers (Shayan: "if agreement drops more than 5 points, go back to 1 per call").
 * Costs n + n/2 flash-lite calls.
 */
const argv = process.argv.slice(2);
const N = Number(argv[argv.indexOf("--n") + 1] ?? 14) || 14;
const MIN_AGREEMENT = 0.95;
const FIELDS = ["photograph", "peopleCount", "cameraSize", "pose", "action", "setting", "identity", "outfit", "anatomy"] as const;

async function main() {
  loadEnv();
  keepAwake();
  const prisma = createPrisma();
  const storage = createStorage(process.env as never);
  const llm = createWorkerLlm(prisma, { ...(process.env as Record<string, string>), MAX_LLM_SPEND_USD: 100 } as never, logger);
  const deps = { prisma, storage, llm, logger } as never;
  // the latest golden keyframes (flash-lite-judged projects), with their parents still in the DB
  const nodes = await prisma.node.findMany({
    where: { type: "shot_keyframe", status: "succeeded", outputKey: { not: null }, project: { golden: true, judgeModel: { contains: "lite" } } },
    orderBy: { createdAt: "desc" }, take: N,
  });
  const parentsOf = async (id: string) => (await prisma.edge.findMany({ where: { toNodeId: id }, include: { from: true } })).map((e) => e.from);
  const items = await Promise.all(nodes.map(async (n) => ({ node: n, parents: await parentsOf(n.id), image: await storage.get(n.outputKey!) })));

  process.env.JUDGE_PAIRS = "0";
  const single: Awaited<ReturnType<typeof gateKeyframe>>[] = [];
  for (const it of items) single.push(await gateKeyframe(deps, { node: it.node, parents: it.parents, image: it.image, projectId: it.node.projectId }));
  process.env.JUDGE_PAIRS = "1";
  const paired: Awaited<ReturnType<typeof gateKeyframe>>[] = [];
  for (let i = 0; i < items.length; i += 2) {
    const two = items.slice(i, i + 2);
    paired.push(...(await Promise.all(two.map((it) => gateKeyframe(deps, { node: it.node, parents: it.parents, image: it.image, projectId: it.node.projectId })))));
  }

  let same = 0, total = 0;
  const per: Record<string, { same: number; total: number }> = {};
  const add = (k: string, a: unknown, b: unknown) => {
    if (a === undefined || b === undefined) return;
    per[k] ??= { same: 0, total: 0 };
    per[k].total++; total++;
    if (a === b) { per[k].same++; same++; }
  };
  items.forEach((_, i) => {
    const s = single[i]!.verdict, p = paired[i]!.verdict;
    add("score", s.score, p.score);
    add("people", s.people, p.people);
    add("gate ok", single[i]!.ok, paired[i]!.ok);
    for (const f of FIELDS) add(f, s.checks?.[f]?.answer, p.checks?.[f]?.answer);
  });
  const agreement = total ? same / total : 0;
  const enabled = agreement >= MIN_AGREEMENT;
  const report = { date: new Date().toISOString(), n: items.length, agreement: Math.round(agreement * 1000) / 10, minAgreement: MIN_AGREEMENT * 100, enabled, per: Object.fromEntries(Object.entries(per).map(([k, v]) => [k, `${v.same}/${v.total}`])) };
  const evals = findUp("evals") ?? resolve(process.cwd(), "../../evals");
  await mkdir(join(evals, "judge"), { recursive: true });
  await writeFile(join(evals, "judge", "pairs.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(`judge pairs vs single, ${items.length} keyframes: ${report.agreement}% of answers agree -> pairs ${enabled ? "ON" : "OFF (1 per call)"}`);
  for (const [k, v] of Object.entries(report.per)) console.log(`  ${k.padEnd(12)} ${v}`);
  await prisma.$disconnect();
}

main().catch((err) => { console.error((err as Error).message); process.exitCode = 1; });
