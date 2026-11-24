/**
 * E2 check on real frames (Shayan 2026-11-24 "go"): the product gate reads the M1b social-ad frames (fictional
 * NORTHFIELD can) against the product photo. Code decides. Spend lands in the ledger via the LLM factory.
 *   OUT=<m1b dir> pnpm --filter @frameloop/worker exec tsx src/golden/e2Check.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPrisma, loadEnv } from "@frameloop/db";
import { createWorkerLlm } from "../llm";
import { logger } from "../logger";
import { readProduct } from "../generation/productGate";

async function main() {
  loadEnv();
  const out = process.env.OUT ?? "";
  const prisma = createPrisma();
  const llm = createWorkerLlm(prisma, { ...(process.env as Record<string, string>), LLM_PROVIDER: "gemini", JUDGE_ON_QUOTA: "wait", MAX_LLM_SPEND_USD: 1 } as never, logger);
  const product = { name: "NORTHFIELD can", labelText: "NORTHFIELD COLD BREW OAT LATTE", image: readFileSync(join(out, "img", "product.png")) };
  const key = JSON.parse(readFileSync(join(out, "KEY-do-not-open.json"), "utf8")) as Record<string, { id: string }>;
  const rows: unknown[] = [];
  const from = process.env.FROM ?? "A01"; // resume after a stop (codes before FROM are skipped)
  for (const [code, k] of Object.entries(key).filter(([c]) => c.startsWith("A") && c >= from).sort()) {
    const c = await readProduct(llm, { frame: readFileSync(join(out, "img", `${k.id}.png`)), product });
    rows.push({ code, id: k.id, ...c });
    console.log(`${code} ${k.id.padEnd(12)} read "${c.reading.labelText}" covered=${c.reading.coveredBy} facing=${c.reading.labelFacing} -> ${c.problems.length ? c.problems.join(" | ") : "PASS"}`);
  }
  writeFileSync(join(out, `e2-check-${from}.json`), JSON.stringify(rows, null, 1));
  await prisma.$disconnect();
}
main().catch((e) => { console.error(`e2 check failed: ${String((e as Error).message).slice(0, 300)}`); process.exit(1); });
