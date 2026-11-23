import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { blur, clipMotion, motionOfFrames, pairFlow } from "./motion";

/** A smooth textured grey frame, shifted dx px to the right (sub-pixel ok). */
function frame(w: number, h: number, dx: number): Uint8Array {
  const f = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const X = x - dx;
    f[y * w + x] = Math.round(128 + 50 * Math.sin(X / 3.1) * Math.cos(y / 4.3) + 30 * Math.sin((X + y) / 7.7));
  }
  return f;
}

describe("clip motion (near-still check, Shayan 2026-11-23)", () => {
  const w = 96, h = 64;
  it("identical frames = 0 motion", () => {
    const a = blur(frame(w, h, 0), w, h);
    expect(pairFlow(a, a, w, h)).toBe(0);
  });
  it("reads a sub-pixel pan close to its true size", () => {
    for (const dx of [0.05, 0.2, 0.5]) {
      const v = pairFlow(blur(frame(w, h, 0), w, h), blur(frame(w, h, dx), w, h), w, h);
      expect(v).toBeGreaterThan(dx * 0.7);
      expect(v).toBeLessThan(dx * 1.3);
    }
  });
  it("a still clip is below the threshold, a slow pan above it", () => {
    const still = motionOfFrames([0, 0, 0, 0].map(() => frame(w, h, 0)), w, h);
    const pan = motionOfFrames([0, 1, 2, 3].map((i) => frame(w, h, i * 0.3)), w, h);
    expect(still.flowMean).toBe(0);
    expect(pan.flowMean).toBeGreaterThan(0.2);
    expect(pan.pairs).toBe(3);
  });
  it("decodes a real clip with ffmpeg (a still test card reads ~0)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "motion-test-"));
    try {
      const f = join(dir, "still.mp4");
      await promisify(execFile)("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=16:duration=1", "-vf", "select=eq(n\\,0),loop=15:1:0", "-pix_fmt", "yuv420p", f]);
      const m = await clipMotion(await readFile(f));
      expect(m.width).toBe(320);
      expect(m.height).toBe(180);
      expect(m.pairs).toBeGreaterThan(5);
      expect(m.flowMean).toBeLessThan(0.02);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
