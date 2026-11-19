import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { JUDGE_FRAMES, judgeShot } from "../continuity/judge";
import { extractFrames } from "../media/frames";
import { avg, EVALS, evalLlm, loadShotFolder, pct, saveResults } from "./common";

/**
 * pnpm eval:continuity (SPEC §11): run the checker on labelled cases in
 * evals/continuity/good/<case>/ and evals/continuity/drifted/<case>/ and report
 * precision / recall for "red" (= drifted). Used to tune the score thresholds.
 */
async function main() {
  const { llm } = evalLlm();
  const rows: { label: "good" | "drifted"; case: string; score: string; sameFace: number; reason: string }[] = [];

  for (const label of ["good", "drifted"] as const) {
    const root = join(EVALS, "continuity", label);
    const cases = (await readdir(root, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory()).map((d) => d.name).sort();
    for (const name of cases) {
      const f = await loadShotFolder(join(root, name));
      if (f.clips.length === 0) { console.warn(`skip ${label}/${name}: no .mp4`); continue; }
      const frames = await extractFrames(await readFile(f.clips[0]!), JUDGE_FRAMES);
      const v = await judgeShot(llm, { frames, sheets: f.sheets, location: f.location, characters: f.meta.characters ?? f.sheets.map(() => ""), locationText: f.meta.location, action: f.meta.action ?? "" });
      rows.push({ label, case: name, score: v.score, sameFace: v.sameFace, reason: v.reason });
      console.log(`${label.padEnd(8)} ${name.padEnd(24)} → ${v.score.padEnd(6)} face ${v.sameFace.toFixed(1)}  ${v.reason}`);
    }
  }
  if (rows.length === 0) throw new Error(`no cases found in ${join(EVALS, "continuity")}/{good,drifted}/ (run pnpm eval:samples for a smoke set)`);

  const tp = rows.filter((r) => r.label === "drifted" && r.score === "red").length;
  const fp = rows.filter((r) => r.label === "good" && r.score === "red").length;
  const fn = rows.filter((r) => r.label === "drifted" && r.score !== "red").length;
  const summary = {
    cases: rows.length,
    precisionRed: pct(tp, tp + fp),
    recallRed: pct(tp, tp + fn),
    confusion: { truePositive: tp, falsePositive: fp, falseNegative: fn, trueNegative: rows.filter((r) => r.label === "good" && r.score !== "red").length },
    amber: rows.filter((r) => r.score === "amber").length,
    avgSameFace: { good: avg(rows.filter((r) => r.label === "good").map((r) => r.sameFace)), drifted: avg(rows.filter((r) => r.label === "drifted").map((r) => r.sameFace)) },
    provider: llm.provider,
  };
  console.log(`\nprecision (red) ${summary.precisionRed}   recall (red) ${summary.recallRed}   amber ${summary.amber}`);
  console.log(`avg sameFace: good ${summary.avgSameFace.good} · drifted ${summary.avgSameFace.drifted}`);
  console.log("\nsaved", await saveResults("continuity", { summary, rows }));
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
