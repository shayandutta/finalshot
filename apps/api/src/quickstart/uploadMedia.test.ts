import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { cutTarget, ffmpegArgs, transcodeUpload, type MediaStore } from "./uploadMedia";

const run = promisify(execFile);
const hasFfmpeg = await run("ffmpeg", ["-version"]).then(() => true, () => false);

/** Round 2c E: convert other types, cut a too-long recording to the picked in / out (local ffmpeg, $0). */
describe("upload conversion and cut", () => {
  it("argument lists (never a shell string): convert, cut, per kind", () => {
    expect(ffmpegArgs("in", "out.m4a", "audio/mp4", { inSec: 1, outSec: 2.5 })).toEqual(["-hide_banner", "-loglevel", "error", "-y", "-i", "in", "-ss", "1.000", "-to", "2.500", "-vn", "-c:a", "aac", "-b:a", "160k", "out.m4a"]);
    expect(ffmpegArgs("in", "out.png", "image/png")).toContain("-frames:v");
    expect(ffmpegArgs("in", "out.mp4", "video/mp4")).toContain("libx264");
    expect(cutTarget("video")).toEqual({ mimeType: "video/mp4", ext: "mp4" });
  });

  it.skipIf(!hasFfmpeg)("a 4 s recording cut to 1-2.5 s becomes a 1.5 s M4A that replaces the upload", async () => {
    const dir = await mkdtemp(join(tmpdir(), "um-"));
    try {
      const wav = join(dir, "tone.wav");
      await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=4", wav]);
      const files = new Map<string, Buffer>([["users/u/assets/a1.ogg", await readFile(wav)]]);
      const store: MediaStore = { get: async (k) => files.get(k)!, put: async (k, b) => { files.set(k, b); }, remove: async (k) => { files.delete(k); } };
      const out = await transcodeUpload(store, "users/u/assets/a1.ogg", cutTarget("audio"), { inSec: 1, outSec: 2.5 });
      expect(out.key).toBe("users/u/assets/a1-cut.m4a");
      expect(out.mimeType).toBe("audio/mp4");
      expect([...files.keys()]).toEqual(["users/u/assets/a1-cut.m4a"]);
      const probeFile = join(dir, "check.m4a");
      await import("node:fs/promises").then((fs) => fs.writeFile(probeFile, files.get(out.key)!));
      const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", probeFile]);
      expect(Number(stdout.trim())).toBeGreaterThan(1.3);
      expect(Number(stdout.trim())).toBeLessThan(1.7);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
