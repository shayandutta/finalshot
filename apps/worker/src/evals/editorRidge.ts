/**
 * Editor pass evidence (docs/EDITOR_PASS.md definition of done): the Ridge at Dawn clips re-cut from an
 * EDL, next to the plain stitch of the same clips. $0: ffmpeg only, no GPU, no LLM.
 *
 *   pnpm --filter @frameloop/worker exec tsx src/evals/editorRidge.ts [dir]
 *
 * dir (default out/streamB) holds in/s1.mp4 + in/s1.png ... in/s3.mp4 + in/s3.png (clip + its keyframe).
 * Writes plain.mp4, edited.mp4, side_by_side.mp4, cuts.png, edl.json, edl.txt into dir.
 */
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { videoSizeFor } from "@frameloop/shared";
import { assembleFilm } from "../assembly/assemble";
import { entryFrames, formatEdl } from "../assembly/edl";
import { editFilm } from "../assembly/editor";

const run = promisify(execFile);
const ff = (args: string[]) => run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { maxBuffer: 64 << 20 });
const duration = async (f: string) => Number((await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f])).stdout.trim());

// Ridge at Dawn (evals/golden/ideas.json): wide (hook) -> medium climb (build) -> close-up at the top (payoff).
// Planned with handles (§2 revised): 4 s + 4 s + the payoff 5 s = 13 s. The idea asks 15 s: three
// shots capped at 4/4/5 s cannot reach it (needs a 4th shot: planner step 4).
const SHOTS = [
  { id: "s1", plannedSec: 4 },
  { id: "s2", plannedSec: 4 },
  { id: "s3", plannedSec: 5, payoff: true },
];

async function main() {
  const dir = resolve(process.argv[2] ?? join(process.cwd(), "../../out/streamB"));
  const clips = await Promise.all(SHOTS.map((s) => readFile(join(dir, "in", `${s.id}.mp4`))));
  const keyframes = await Promise.all(SHOTS.map((s) => readFile(join(dir, "in", `${s.id}.png`))));
  const size = videoSizeFor("16:9", "modal:wan22");

  const plain = await assembleFilm(clips, size);
  await writeFile(join(dir, "plain.mp4"), plain);
  const { film, edl } = await editFilm(SHOTS.map((s, i) => ({ ...s, clip: clips[i]!, keyframe: keyframes[i]! })), { size });
  await writeFile(join(dir, "edited.mp4"), film);
  await writeFile(join(dir, "edl.json"), JSON.stringify(edl, null, 2));
  const text = formatEdl(edl);
  await writeFile(join(dir, "edl.txt"), text + "\n");

  const P = join(dir, "plain.mp4"), E = join(dir, "edited.mp4");
  const [dp, de] = [await duration(P), await duration(E)];
  const T = Math.max(dp, de);
  // side by side: plain | edited, the shorter one padded with black to the same length
  // (this ffmpeg build has no drawtext: plain is always on the LEFT / TOP, edited on the RIGHT / BOTTOM)
  await ff(["-i", P, "-i", E, "-filter_complex",
    `[0:v]tpad=stop_mode=add:stop_duration=${(T - dp + 0.05).toFixed(3)}:color=black,trim=duration=${T.toFixed(3)}[l];` +
    `[1:v]tpad=stop_mode=add:stop_duration=${(T - de + 0.05).toFixed(3)}:color=black,trim=duration=${T.toFixed(3)}[r];[l][r]hstack[v]`,
    "-map", "[v]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-r", "24", join(dir, "side_by_side.mp4")]);

  // contact sheet: for each cut, the last 2 frames before it and the first 2 after it, plain row (top) then edited row (bottom)
  const cutsPlain: number[] = [];
  let acc = 0;
  for (const c of clips.slice(0, -1)) { acc += Math.max(1, Math.round((await durationOf(c)) * 24)); cutsPlain.push(acc); }
  const { frames, overlap } = entryFrames(edl);
  const cutsEdit: number[] = [];
  acc = 0;
  for (let i = 0; i < frames.length - 1; i++) { acc += frames[i]! - overlap[i + 1]!; cutsEdit.push(acc + overlap[i + 1]!); }
  const rows: string[] = [];
  for (const [name, file, cuts] of [["plain", P, cutsPlain], ["edited", E, cutsEdit]] as const) {
    const pick = cuts.flatMap((c) => [c - 2, c - 1, c, c + 1]);
    const out = join(dir, `cuts_${name}.png`);
    await ff(["-i", file, "-vf", `select='${pick.map((n) => `eq(n\\,${n})`).join("+")}',scale=320:-2,tile=${pick.length}x1:padding=4:color=white`, "-frames:v", "1", "-fps_mode", "vfr", out]);
    rows.push(out);
  }
  await ff(["-i", rows[0]!, "-i", rows[1]!, "-filter_complex", "[0:v][1:v]vstack", join(dir, "cuts.png")]);

  console.log(text);
  console.log(`plain ${dp.toFixed(3)} s · edited ${de.toFixed(3)} s (planned ${edl.plannedSec} s)`);
  console.log(`cuts (film frame of the first frame after each cut): plain ${cutsPlain.join(", ")} · edited ${cutsEdit.join(", ")}`);
  console.log(["plain.mp4", "edited.mp4", "side_by_side.mp4", "cuts.png", "edl.json"].map((f) => join(dir, f)).join("\n"));
}

async function durationOf(clip: Buffer): Promise<number> {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const d = await mkdtemp(join(tmpdir(), "frameloop-dur-"));
  try { await writeFile(join(d, "c.mp4"), clip); return await duration(join(d, "c.mp4")); } finally { await rm(d, { recursive: true, force: true }); }
}

main().catch((e) => { console.error(e); process.exit(1); });
