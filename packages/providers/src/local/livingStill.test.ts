import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ffmpeg } from "../mock/ffmpeg";
import { renderLivingStill } from "./livingStill";

/** Raw grey pixels of an image or of a video's first frame, at 64x36. */
async function grey(file: string, dir: string, name: string): Promise<Buffer> {
  const out = join(dir, `${name}.gray`);
  await ffmpeg(["-i", file, "-frames:v", "1", "-vf", "scale=64:36,format=gray", "-f", "rawvideo", out]);
  return readFile(out);
}

describe("living still (GPU fallback only)", () => {
  it("frame 1 is the keyframe: no offset, no zoom, no vignette (Ridge at Dawn s1 matched 0.57)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "still-"));
    const img = join(dir, "kf.png");
    await ffmpeg(["-f", "lavfi", "-i", "testsrc2=size=320x180", "-frames:v", "1", img]);
    const out = join(dir, "out.mp4");
    await renderLivingStill(await readFile(img), out, { width: 320, height: 180, seconds: 1, seed: 1, move: "drift" });
    const [a, b] = [await grey(img, dir, "kf"), await grey(out, dir, "f0")];
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff += Math.abs(a[i]! - b[i]!);
    expect(diff / a.length).toBeLessThan(6); // mean grey difference out of 255 (grain + video encoding only)
  }, 60_000);
});
