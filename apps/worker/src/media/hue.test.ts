import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { ONE_HUE_SHARE } from "../generation/keyframeGate";
import { dominantHueShare } from "./hue";

const run = promisify(execFile);
const png = async (src: string) => (await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", src, "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"], { encoding: "buffer" })).stdout as Buffer;

describe("one-colour light measure (§5.10 item 4)", () => {
  it("the Paratha keyframes are flagged (all amber)", async () => {
    for (const n of [1, 2, 3]) {
      const { share } = await dominantHueShare(await readFile(join(process.cwd(), `../../evals/judge/bad/paratha/keyframe${n}.png`)));
      expect(share).toBeGreaterThan(ONE_HUE_SHARE);
    }
  });
  it("a many-coloured image is not; a grey one has no hue at all", async () => {
    expect((await dominantHueShare(await png("testsrc=s=320x240"))).share).toBeLessThan(0.6);
    expect((await dominantHueShare(await png("color=c=gray:s=64x64"))).share).toBe(0);
  });
});
