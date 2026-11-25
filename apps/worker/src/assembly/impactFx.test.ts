/**
 * Action motion item 5 (impact effects) + item 2's ffmpeg proof: pure filter-string tests, then real ffmpeg renders on
 * generated test clips ($0: lavfi patterns, no model).
 */
import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FILM_FPS, type Edl } from "./edl";
import { actionFxEnabled, entryImpacts, IMPACT, impactFilter, impactStrength, parsePhotosensitivity, photosensitivityRecord } from "./impactFx";

const edl = (o: Partial<Edl> = {}): Edl => ({
  entries: [
    { shotId: "a", inSec: 0, outSec: 2, cutIn: "fade_in", cutInSec: 0, reason: "" },
    { shotId: "b", inSec: 0.5, outSec: 2.5, cutIn: "hard", reason: "", contactSec: 1.5 },
    { shotId: "c", inSec: 0, outSec: 2, cutIn: "hard", reason: "", contactSec: 1, speed: 0.5 },
  ],
  fadeOutSec: 0, look: { heroShotId: "c", grade: "none", grain: 0 },
  contacts: [{ shotId: "b", filmSec: 3, strength: 0.5 }, { shotId: "c", filmSec: 6, strength: 1, hero: true }],
  ...o,
});

describe("impact effects (pure)", () => {
  it("off by default; ACTION_FX=1 turns them on", () => {
    expect(actionFxEnabled({})).toBe(false);
    expect(actionFxEnabled({ ACTION_FX: "0" })).toBe(false);
    expect(actionFxEnabled({ ACTION_FX: "1" })).toBe(true);
  });
  it("the hero hit is strongest; others scale with the measured strength (0.55-0.9)", () => {
    expect(impactStrength({ strength: 0.2, hero: true })).toBe(1);
    expect(impactStrength({ strength: 0 })).toBe(0.55);
    expect(impactStrength({ strength: 1 })).toBe(0.9);
  });
  it("each entry's contact in its own on-screen frames (after a speed change); none without a contact", () => {
    expect(entryImpacts(edl())).toEqual([undefined, { frame: 24, k: 0.725, hero: false }, { frame: 48, k: 1, hero: true }]);
    expect(entryImpacts(edl({ contacts: undefined }))).toEqual([undefined, undefined, undefined]);
  });
  it("the filter: zoom punch + decaying shake (one zoompan), a 1-frame flash (2 on the hero), a 0.15 s split, a vignette pulse", () => {
    const f = impactFilter({ frame: 24, k: 0.725, hero: false }, 1280, 720);
    expect(f).toMatch(/^zoompan=z='1\+0\.058\*if\(gte\(on,24\),exp\(-\(on-24\)\/6\),0\)':x='iw\/2-\(iw\/zoom\/2\)\+18\.56\*/);
    expect(f).toMatch(/:d=1:s=1280x720:fps=24,/);
    expect(f).toMatch(/eq=brightness='0\.3625\*eq\(n,24\)':eval=frame:enable='between\(n,24,24\)'/);
    expect(f).toMatch(new RegExp(`rgbashift=rh=-6:bh=6:enable='between\\(n,24,${24 + Math.round(IMPACT.splitSec * FILM_FPS) - 1}\\)'`));
    expect(f).toMatch(/vignette=angle='0\.05\+0\.3988\*if\(gte\(n,24\),exp\(-\(n-24\)\/4\.8\),0\)':eval=frame:enable='between\(n,24,37\)'/);
    expect(f.endsWith(",")).toBe(true);
    const hero = impactFilter({ frame: 10, k: 1, hero: true }, 1280, 720);
    expect(hero).toMatch(/eq=brightness='0\.5\*\(eq\(n,10\)\+0\.5\*eq\(n,11\)\)':eval=frame:enable='between\(n,10,11\)'/);
    expect(hero).toMatch(/z='1\+0\.08\*/);
  });
  it("the shake always fits inside the punch's crop margin (no edge shows)", () => {
    // margin at time t: W/2 * (1 - 1/zoom(t)); shake: A * exp(-t / shakeTau); checked over the first second
    for (let t = 0; t < 1; t += 1 / FILM_FPS) {
      const zoom = 1 + IMPACT.zoom * Math.exp(-t / IMPACT.zoomDecaySec);
      expect(IMPACT.shake * Math.exp(-t / IMPACT.shakeDecaySec)).toBeLessThanOrEqual((1 - 1 / zoom) / 2 + 1e-9);
    }
  });
  it("photosensitivity: parses ffmpeg's per-frame badness, counts flagged frames and those near a contact", () => {
    const log = ["[Parsed_photosensitivity_0 @ 0x1] badness:      0 ->   100 /  15360 (1% - OK)", "x", "[Parsed_photosensitivity_0 @ 0x1] badness:  47328 ->  47328 /  15360 (308% - EXCEEDED)", "[Parsed_photosensitivity_0 @ 0x1] badness:  5 ->  5 /  15360 (40% - OK)"].join("\n");
    expect(parsePhotosensitivity(log)).toEqual([1, 308, 40]);
    // the real format: "( 92% - OK)", and with showinfo after it a frame without a line (a still frame) reads 0
    const info = (n: number) => `[Parsed_showinfo_2 @ 0x2] n:  ${n} pts:  ${n}000 pts_time:0`;
    const real = ["[Parsed_photosensitivity_1 @ 0x1] badness:      0 ->  18129 /  15360 (118% - EXCEEDED)", info(0), info(1), "[Parsed_photosensitivity_1 @ 0x1] badness:   9144 ->   9144 /  15360 ( 59% - OK)", info(2)].join("\n");
    expect(parsePhotosensitivity(real)).toEqual([118, 0, 59]);
    expect(photosensitivityRecord([1, 308, 40], [0.05])).toEqual({ checked: true, frames: 3, flaggedFrames: 1, maxPct: 308, nearContacts: 1, firstFlaggedSec: 0.042 });
    expect(photosensitivityRecord([1, 40], [])).toEqual({ checked: true, frames: 2, flaggedFrames: 0, maxPct: 40, nearContacts: 0 });
  });
});

describe("impact effects and contact cuts render (ffmpeg, generated clips: no model, $0)", () => {
  const ff = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
  // ffmpeg reads the films from temp files (a piped mp4 is read only in part on Windows)
  const dir = mkdtempSync(join(tmpdir(), "frameloop-impact-test-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  let k = 0;
  const file = (b: Buffer, ext = "mp4") => { const f = join(dir, `f${k++}.${ext}`); writeFileSync(f, b); return f; };
  const gen = (args: string[]) => { const f = join(dir, `g${k++}.mp4`); execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args, "-c:v", "libx264", "-pix_fmt", "yuv420p", f]); return readFileSync(f); };
  const luma = (mp4: Buffer, frame: number) => {
    const raw = execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", file(mp4), "-vf", `select=eq(n\\,${frame}),scale=1:1,format=gray`, "-frames:v", "1", "-fps_mode", "vfr", "-f", "rawvideo", "pipe:1"]);
    return raw[0]!;
  };
  const frameCount = (mp4: Buffer) => Number(execFileSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", file(mp4)]).toString().trim());
  const key = (clip: Buffer) => { const f = join(dir, `k${k++}.png`); execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", file(clip), "-frames:v", "1", f]); return readFileSync(f); };

  it.skipIf(!ff)("cutFilm with impacts: the contact frame flashes brighter, the frame count is unchanged, photosensitivity is read", async () => {
    const { cutFilm } = await import("./editor");
    const { checkPhotosensitivity } = await import("./impactFx");
    const grey = gen(["-f", "lavfi", "-i", "smptebars=s=320x180:r=24:d=3"]);
    const e: Edl = { entries: [
      { shotId: "a", clip: 0, inSec: 0, outSec: 2, cutIn: "fade_in", cutInSec: 0, reason: "" },
      { shotId: "b", clip: 1, inSec: 0, outSec: 2, cutIn: "hard", reason: "", contactSec: 1 },
    ], fadeOutSec: 0, look: { heroShotId: "b", grade: "none", grain: 0 }, contacts: [{ shotId: "b", filmSec: 3, strength: 1, hero: true }] };
    const opts = { size: { width: 320, height: 180 }, grade: false, hasAudio: [false, false] };
    const plain = await cutFilm([grey, grey], e, opts);
    const fx = await cutFilm([grey, grey], e, { ...opts, impacts: true });
    expect(frameCount(fx)).toBe(96);
    const at = 48 + 24; // entry b starts at film frame 48; its contact is 1 s in
    expect(luma(fx, at) - luma(plain, at)).toBeGreaterThan(40); // the flash
    expect(Math.abs(luma(fx, 20) - luma(plain, 20))).toBeLessThan(4); // entry a: untouched
    const photo = await checkPhotosensitivity(fx, [3]);
    expect(photo.checked).toBe(true);
    expect(photo.frames).toBe(96);
  }, 120_000);

  it.skipIf(!ff)("editFilm: a planned late contact is measured from the clip and kept in the cut, ACTION_FX on records the check", async () => {
    const { editFilm } = await import("./editor");
    // 81 frames at 16 fps (Wan-like): colour bars with a little temporal noise, a hard bright frame at frame 70 (the hit)
    const hit = gen(["-f", "lavfi", "-i", "smptebars=s=320x180:r=16", "-frames:v", "81", "-vf", "noise=alls=8:allf=t,eq=brightness='0.3*eq(n\\,70)':eval=frame"]);
    const calm = gen(["-f", "lavfi", "-i", "smptebars=s=320x180:r=16", "-frames:v", "81", "-vf", "noise=alls=8:allf=t"]);
    const shots = [
      { id: "s1", plannedSec: 3.5, clip: hit, keyframe: key(hit), contact: { what: "the fist meets the pad", at: 0.85, hit: "punch" as const } },
      { id: "s2", plannedSec: 4, clip: calm, keyframe: key(calm), payoff: true },
    ];
    const r = await editFilm(shots, { size: { width: 320, height: 180 }, grade: false, match: false, actionFx: true });
    const e = r.edl.entries[0]!;
    expect(e.contactSec).toBe(70 / 16);
    expect(e.outSec).toBeGreaterThanOrEqual(70 / 16 + 3 / 24);
    expect(r.edl.contacts).toEqual([{ shotId: "s1", filmSec: Math.round((70 / 16 - e.inSec) * 1e4) / 1e4, strength: 1, hit: "punch" }]);
    expect(r.photosensitivity?.checked).toBe(true);
    const off = await editFilm(shots, { size: { width: 320, height: 180 }, grade: false, match: false, actionFx: false });
    expect(off.photosensitivity).toBeUndefined();
    expect(off.edl).toEqual(r.edl); // the effects never change the EDL
  }, 180_000);
});
