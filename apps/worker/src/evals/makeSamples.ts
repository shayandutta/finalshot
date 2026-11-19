import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { EVALS } from "./common";

const run = promisify(execFile);
const ff = (args: string[]) => run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);

/**
 * pnpm eval:samples: a tiny SYNTHETIC smoke set so every eval command runs
 * end to end. Colour cards stand in for characters: "good" clips match their
 * sheet's colour, "drifted" clips don't. Replace with real labelled shots for
 * meaningful numbers.
 */
async function sheet(dir: string, colour: string) {
  await mkdir(dir, { recursive: true });
  await ff(["-f", "lavfi", "-i", `color=c=${colour}:s=512x512`, "-frames:v", "1", join(dir, "sheet.png")]);
  await writeFile(join(dir, "meta.json"), JSON.stringify({ characters: [`a figure dressed entirely in ${colour}`], action: "the figure stands still" }, null, 2));
}
const clip = (file: string, colour: string) => ff(["-f", "lavfi", "-i", `color=c=${colour}:s=832x480:d=2`, "-pix_fmt", "yuv420p", file]);

async function main() {
  const pairs = [["yellow", "yellow", "blue"], ["red", "red", "green"], ["white", "white", "black"]] as const;
  for (const [i, [sheetColour, good, bad]] of pairs.entries()) {
    const g = join(EVALS, "continuity", "good", `sample-${i + 1}`);
    const d = join(EVALS, "continuity", "drifted", `sample-${i + 1}`);
    await sheet(g, sheetColour); await clip(join(g, "clip.mp4"), good);
    await sheet(d, sheetColour); await clip(join(d, "clip.mp4"), bad);
  }
  for (const [set, colours] of [["a", ["yellow", "blue", "yellow"]], ["b", ["yellow", "yellow", "yellow"]]] as const) {
    const dir = join(EVALS, "compare", set);
    await sheet(dir, "yellow");
    for (const [i, c] of colours.entries()) await clip(join(dir, `shot-${i + 1}.mp4`), c);
  }
  console.log(`synthetic samples written under ${EVALS}/continuity and ${EVALS}/compare`);
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
