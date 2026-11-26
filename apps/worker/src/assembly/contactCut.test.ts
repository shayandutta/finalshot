/**
 * Action motion item 2's ffmpeg proof: a planned contact is measured from a real (generated) clip and kept in the cut.
 * $0: lavfi patterns, no model. (The impact effects that used to live next to this were deleted, Shayan 2026-11-26.)
 */
import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("contact cuts render (ffmpeg, generated clips: no model, $0)", () => {
  const ff = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
  // ffmpeg reads the films from temp files (a piped mp4 is read only in part on Windows)
  const dir = mkdtempSync(join(tmpdir(), "frameloop-contact-test-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  let k = 0;
  const file = (b: Buffer, ext = "mp4") => { const f = join(dir, `f${k++}.${ext}`); writeFileSync(f, b); return f; };
  const gen = (args: string[]) => { const f = join(dir, `g${k++}.mp4`); execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args, "-c:v", "libx264", "-pix_fmt", "yuv420p", f]); return readFileSync(f); };
  const key = (clip: Buffer) => { const f = join(dir, `k${k++}.png`); execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", file(clip), "-frames:v", "1", f]); return readFileSync(f); };

  it.skipIf(!ff)("editFilm: a planned late contact is measured from the clip and kept in the cut; no effects, no photosensitivity record", async () => {
    const { editFilm } = await import("./editor");
    // 81 frames at 16 fps (Wan-like): colour bars with a little temporal noise, a hard bright frame at frame 70 (the hit)
    const hit = gen(["-f", "lavfi", "-i", "smptebars=s=320x180:r=16", "-frames:v", "81", "-vf", "noise=alls=8:allf=t,eq=brightness='0.3*eq(n\,70)':eval=frame"]);
    const calm = gen(["-f", "lavfi", "-i", "smptebars=s=320x180:r=16", "-frames:v", "81", "-vf", "noise=alls=8:allf=t"]);
    const shots = [
      { id: "s1", plannedSec: 3.5, clip: hit, keyframe: key(hit), contact: { what: "the fist meets the pad", at: 0.85, hit: "punch" as const } },
      { id: "s2", plannedSec: 4, clip: calm, keyframe: key(calm), payoff: true },
    ];
    const r = await editFilm(shots, { size: { width: 320, height: 180 }, grade: false, match: false });
    const e = r.edl.entries[0]!;
    expect(e.contactSec).toBe(70 / 16);
    expect(e.outSec).toBeGreaterThanOrEqual(70 / 16 + 3 / 24);
    expect(r.edl.contacts).toEqual([{ shotId: "s1", filmSec: Math.round((70 / 16 - e.inSec) * 1e4) / 1e4, strength: 1, hit: "punch" }]);
    expect("photosensitivity" in r).toBe(false);
  }, 180_000);
});
