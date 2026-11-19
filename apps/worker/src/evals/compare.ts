import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { JUDGE_FRAMES, judgeShot } from "../continuity/judge";
import { extractFrames } from "../media/frames";
import { avg, evalLlm, flag, loadShotFolder, pct, saveResults } from "./common";

/**
 * pnpm compare -- --a <folder> --b <folder> (SPEC §11): run the checker on two
 * sets of clips (e.g. a film made elsewhere vs one made in frameloop) and print
 * drifted shots per set + average sameFace. Each folder: sheet*.png (+ optional
 * location.png, meta.json) and the clips as *.mp4.
 */
async function judgeSet(dir: string, llm: ReturnType<typeof evalLlm>["llm"]) {
  const f = await loadShotFolder(dir);
  if (f.clips.length === 0) throw new Error(`${dir}: no .mp4 clips`);
  const shots = [];
  for (const clip of f.clips) {
    const frames = await extractFrames(await readFile(clip), JUDGE_FRAMES);
    const v = await judgeShot(llm, { frames, sheets: f.sheets, location: f.location, characters: f.meta.characters ?? f.sheets.map(() => ""), locationText: f.meta.location, action: f.meta.action ?? "" });
    shots.push({ clip: basename(clip), ...v });
    console.log(`  ${basename(dir)}/${basename(clip).padEnd(24)} → ${v.score.padEnd(6)} face ${v.sameFace.toFixed(1)}  ${v.reason}`);
  }
  const drifted = shots.filter((s) => s.score === "red").length;
  return { folder: dir, shots: shots.length, drifted, driftedRate: pct(drifted, shots.length), amber: shots.filter((s) => s.score === "amber").length, avgSameFace: avg(shots.map((s) => s.sameFace)), detail: shots };
}

async function main() {
  const a = flag("a"), b = flag("b");
  if (!a || !b) throw new Error("usage: pnpm compare -- --a <folder of clips> --b <folder of clips>");
  const { llm } = evalLlm();
  const A = await judgeSet(resolve(a), llm);
  const B = await judgeSet(resolve(b), llm);

  console.log(`\n${"set".padEnd(10)}${"shots".padEnd(8)}${"drifted".padEnd(16)}${"amber".padEnd(8)}avg sameFace`);
  for (const [name, s] of [["A", A], ["B", B]] as const) {
    console.log(`${name.padEnd(10)}${String(s.shots).padEnd(8)}${`${s.drifted} (${s.driftedRate})`.padEnd(16)}${String(s.amber).padEnd(8)}${s.avgSameFace}`);
  }
  console.log("\nsaved", await saveResults("compare", { a: A, b: B, provider: llm.provider }));
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
