import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { cameraMoveOf, probe, shotsFromCuts } from "./videoAnalysis";

const hasFfmpeg = await promisify(execFile)("ffmpeg", ["-version"]).then(() => true, () => false);

const W = 64, H = 36;
/** A textured test frame shifted by (sx, sy) pixels. */
const frame = (sx: number, sy: number) => {
  const f = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) f[y * W + x] = (((x + sx) * 37) ^ ((y + sy) * 91)) & 255;
  return f;
};

describe("reference video analyzer (local, $0)", () => {
  it("turns cuts into shots and merges flashes", () => {
    expect(shotsFromCuts([2, 2.2, 6], 10)).toEqual([{ start: 0, end: 2.2 }, { start: 2.2, end: 6 }, { start: 6, end: 10 }]);
  });
  it("reads a pan and a still camera from frame motion", () => {
    expect(cameraMoveOf([0, 1, 2, 3, 4].map((i) => frame(i * 3, 0))).move).toBe("pan");
    expect(cameraMoveOf([0, 1, 2, 3].map(() => frame(0, 0))).move).toBe("static");
  });
  // Leftovers L3: probe threw on a voice recording (no video stream), so every audio upload was refused as unreadable
  it.skipIf(!hasFfmpeg)("measures an audio-only recording (no video stream)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "probe-"));
    try {
      const file = join(dir, "voice.wav");
      await promisify(execFile)("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", file]);
      const p = await probe(file);
      expect(p.durationSec).toBeCloseTo(3, 1);
      expect([p.width, p.height]).toEqual([0, 0]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
