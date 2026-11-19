import { SHOTLIST_SYSTEM, shotlistPrompt } from "@frameloop/llm";
import { checkShotList, ShotListSchema } from "@frameloop/shared";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { EVALS, evalLlm, pct, saveResults } from "./common";

/**
 * pnpm eval:shotlist (SPEC §11): Quickstart on every evals/scripts/*.txt.
 * Reports, on the FIRST reply: schema pass rate and referential-check pass rate;
 * overall: final success after the repair loop, and repairs used.
 */
async function main() {
  const dir = join(EVALS, "scripts");
  const files = (await readdir(dir)).filter((f) => f.endsWith(".txt")).sort();
  const { llm, replies } = evalLlm();
  const rows = [];

  for (const file of files) {
    const script = await readFile(join(dir, file), "utf8");
    const start = replies.length;
    let ok = false;
    let repairs = 0;
    let error = "";
    try {
      ({ repairs } = await llm.structured(ShotListSchema, { purpose: "shotlist", system: SHOTLIST_SYSTEM, prompt: shotlistPrompt(script), check: checkShotList }));
      ok = true;
    } catch (err) {
      error = (err as Error).message.slice(0, 160);
      repairs = replies.length - start - 1;
    }
    const first = replies[start]?.text ?? "";
    let json: unknown = null;
    try { json = JSON.parse(first.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")); } catch { /* not JSON */ }
    const schema = ShotListSchema.safeParse(json);
    const refs = schema.success && checkShotList(schema.data).length === 0;
    rows.push({ file, firstTrySchema: schema.success, firstTryRefs: refs, ok, repairs, shots: schema.success ? schema.data.shots.length : null, error });
    console.log(`${ok ? "✓" : "✗"} ${file.padEnd(28)} schema ${schema.success ? "✓" : "✗"}  refs ${refs ? "✓" : "✗"}  repairs ${repairs}${error ? `  (${error})` : ""}`);
  }

  const n = rows.length;
  const summary = {
    scripts: n,
    schemaPassRate: pct(rows.filter((r) => r.firstTrySchema).length, n),
    referentialPassRate: pct(rows.filter((r) => r.firstTryRefs).length, n),
    finalSuccessRate: pct(rows.filter((r) => r.ok).length, n),
    totalRepairs: rows.reduce((s, r) => s + Math.max(0, r.repairs), 0),
    provider: llm.provider,
  };
  console.log("\nfirst-try schema pass  ", summary.schemaPassRate);
  console.log("first-try refs pass    ", summary.referentialPassRate);
  console.log("final success (≤2 fix) ", summary.finalSuccessRate);
  console.log("repairs used           ", summary.totalRepairs);
  console.log("\nsaved", await saveResults("shotlist", { summary, rows }));
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
