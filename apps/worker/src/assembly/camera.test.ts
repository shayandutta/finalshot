import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { buildEdl, entryFrames, withCameraMoves, type ClipMeasure, type Edl } from "./edl";
import { cutFilm } from "./editor";
import { brandFontFile } from "./endCard";
import { cameraFilter, cameraSource, cameraTiming, CRASH_ZOOM, seedOf } from "./camera";

/** Part 8 editor camera moves on tiny generated clips (ffmpeg lavfi, 320x180, 16 fps like Wan). $0, no model, no LLM. */
const run = promisify(execFile);
async function withTemp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "fl-camera-test-"));
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}
/** a still black frame with a white box in the middle (a zoom in makes the frame brighter) */
const boxClip = (seconds = 3) => withTemp(async (dir) => {
  const out = join(dir, "c.mp4");
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=320x180:r=16,drawbox=x=140:y=70:w=40:h=40:color=white:t=fill", "-t", String(seconds), "-pix_fmt", "yuv420p", out]);
  return readFile(out);
});
/** gray frame n at 160x90: mean luma, and the box's centre of mass (x, y) */
const frameAt = (video: Buffer, n: number) => withTemp(async (dir) => {
  const f = join(dir, "f.mp4");
  await writeFile(f, video);
  const { stdout } = await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", f, "-vf", `select=eq(n\\,${n}),scale=160:90,format=gray`, "-frames:v", "1", "-f", "rawvideo", "-"], { encoding: "buffer", maxBuffer: 1 << 20 });
  let luma = 0, mx = 0, my = 0, m = 0;
  for (let y = 0; y < 90; y++) for (let x = 0; x < 160; x++) { const v = stdout[y * 160 + x]!; luma += v; if (v > 128) { mx += x; my += y; m++; } }
  return { luma: luma / (160 * 90), x: m ? mx / m : 0, y: m ? my / m : 0, raw: stdout as Buffer };
});
const frameCount = (video: Buffer) => withTemp(async (dir) => {
  const f = join(dir, "f.mp4");
  await writeFile(f, video);
  const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", f]);
  return Number(stdout.trim());
});
const size = { width: 320, height: 180 };
const oneShot = (camera: Edl["entries"][number]["camera"], extra: Partial<Edl["entries"][number]> = {}): Edl => ({
  entries: [{ shotId: "a", inSec: 0, outSec: 2, cutIn: "hard", reason: "t", ...(camera ? { camera } : {}), ...extra }],
  fadeOutSec: 0, look: { heroShotId: "a", grade: "none", grain: 0 },
});
const flat = (sec: number, fps = 16): ClipMeasure => ({ fps, ssim: Array(Math.round(sec * fps)).fill(0.9), motion: Array(Math.round(sec * fps)).fill(1) });

describe("Part 8 camera timing and wiring (pure)", () => {
  it("crash zoom in lands late, out early, 0.25 s each; dolly zoom spans the shot; handheld has no peak", () => {
    expect(cameraTiming("crash_zoom_in", 2)).toEqual({ kind: "crash_zoom_in", startSec: 1.2, endSec: 1.45, peakSec: 1.45 });
    expect(cameraTiming("crash_zoom_out", 2)).toEqual({ kind: "crash_zoom_out", startSec: 0.6, endSec: 0.85, peakSec: 0.85 });
    expect(cameraTiming("crash_zoom_in", 0.2)).toMatchObject({ startSec: 0, endSec: 0.2 });
    expect(cameraTiming("dolly_zoom", 3)).toEqual({ kind: "dolly_zoom", startSec: 0, endSec: 3, peakSec: 1.5 });
    expect(cameraTiming("handheld", 3, 7)).toEqual({ kind: "handheld", startSec: 0, endSec: 3, seed: 7 });
    expect(cameraSource(cameraTiming("crash_zoom_in", 2), 320, 180)).toEqual({ width: 640, height: 360 });
    expect(cameraSource(cameraTiming("handheld", 2), 320, 180)).toEqual({ width: 352, height: 198 });
    expect(cameraFilter(cameraTiming("crash_zoom_in", 2), 320, 180, 24)).toMatch(/^zoompan=z='1\+\(0\.6\)\*clip\(\(on-29\)\/6,0,1\)/);
    expect(seedOf("s1")).toBe(seedOf("s1"));
    expect(seedOf("s1")).not.toBe(seedOf("s2"));
  });
  it("whip pan = the Part 3 transition, hyperlapse = x2 speed, unless the shot sets its own", () => {
    expect(withCameraMoves({ camera: ["whip_pan"] })).toMatchObject({ transitionOut: "whip_pan" });
    expect(withCameraMoves({ camera: ["whip_pan"], transitionOut: "object_wipe" as const })).toMatchObject({ transitionOut: "object_wipe" });
    expect(withCameraMoves({ camera: ["hyperlapse"] })).toMatchObject({ speed: 2 });
    expect(withCameraMoves({ camera: ["hyperlapse"], speed: 0.5 })).toMatchObject({ speed: 0.5 });
  });
  it("the EDL carries each shot's editor move and the big-move peaks in film time (sound sync)", () => {
    const edl = buildEdl([
      { id: "s1", plannedSec: 3, clipSec: 3.0625, measure: flat(3.0625), camera: ["handheld"] },
      { id: "s2", plannedSec: 3, clipSec: 3.0625, measure: flat(3.0625), camera: ["push_in", "crash_zoom_in"], transitionOut: "whip_pan" },
      { id: "s3", plannedSec: 3, clipSec: 3.0625, measure: flat(3.0625), camera: ["fpv"], payoff: true },
    ], {}, { coldOpen: { shotId: "s2" }, overlays: [{ shotId: "s1", text: "Wait for it" }] });
    const shots = edl.entries.filter((e) => !e.kind);
    expect(shots[0]!.camera).toMatchObject({ kind: "handheld", seed: seedOf("s1") });
    expect(shots[0]!.overlay).toEqual({ text: "Wait for it" });
    expect(shots[1]!.camera).toMatchObject({ kind: "crash_zoom_in" });
    expect(shots[1]!.reason).toMatch(/camera: crash_zoom_in \(editor\)/);
    expect(edl.entries[0]).toMatchObject({ kind: "cold_open" });
    expect(edl.entries[0]!.camera).toBeUndefined();
    const { frames, overlap } = entryFrames(edl);
    const s2Start = (frames[0]! + frames[1]!) / 24;
    const s3Start = (frames[0]! + frames[1]! + frames[2]! - overlap[3]!) / 24;
    expect(edl.peaks).toEqual([
      { shotId: "s2", move: "crash_zoom_in", filmSec: expect.closeTo(s2Start + shots[1]!.camera!.peakSec!, 3) },
      { shotId: "s3", move: "fpv", filmSec: expect.closeTo(s3Start + frames[3]! / 24 / 2, 3) },
    ]);
    expect(buildEdl([{ id: "a", plannedSec: 3, clipSec: 3.0625, measure: flat(3.0625), camera: ["push_in"] }]).peaks).toBeUndefined();
  });
  it("the processor takes the moves from the plan's spec and the overlays for shots in the film", async () => {
    const { editFields, structureOf } = await import("./processor");
    expect(editFields({ move: "push_in", move2: "crash_zoom_in" })).toEqual({ camera: ["push_in", "crash_zoom_in"] });
    expect(editFields({ move: "static" })).toEqual({});
    expect(structureOf({ overlays: [{ shotId: "s1", text: "Hi" }, { shotId: "gone", text: "x" }] }, ["s1"])).toEqual({ overlays: [{ shotId: "s1", text: "Hi" }] });
  });
});

describe("Part 8 camera moves cut with ffmpeg (tiny lavfi clips)", () => {
  it("crash zoom in: the box grows ~1.6x (area ~2.6x) after the ramp, centred; exact frame count", async () => {
    const film = await cutFilm([await boxClip()], oneShot(cameraTiming("crash_zoom_in", 2)), { size, hasAudio: [false] });
    expect(await frameCount(film)).toBe(48);
    const [before, after] = [await frameAt(film, 10), await frameAt(film, 44)];
    expect(after.luma / before.luma).toBeGreaterThan(CRASH_ZOOM * CRASH_ZOOM * 0.8);
    expect(after.luma / before.luma).toBeLessThan(CRASH_ZOOM * CRASH_ZOOM * 1.2);
    expect(Math.abs(after.x - 80)).toBeLessThan(2);
    expect(Math.abs(after.y - 45)).toBeLessThan(2);
  }, 60_000);
  it("crash zoom out: tight first, the box shrinks back after the ramp", async () => {
    const film = await cutFilm([await boxClip()], oneShot(cameraTiming("crash_zoom_out", 2)), { size, hasAudio: [false] });
    const [before, after] = [await frameAt(film, 5), await frameAt(film, 40)];
    expect(before.luma / after.luma).toBeGreaterThan(2);
  }, 60_000);
  it("dolly-zoom feel: a slow counter zoom-out across the whole shot (each step small)", async () => {
    const film = await cutFilm([await boxClip()], oneShot(cameraTiming("dolly_zoom", 2)), { size, hasAudio: [false] });
    const l = await Promise.all([0, 12, 24, 36, 47].map(async (n) => (await frameAt(film, n)).luma));
    for (let i = 1; i < l.length; i++) expect(l[i]!).toBeLessThan(l[i - 1]! + 0.05);
    expect(l[0]! / l.at(-1)!).toBeGreaterThan(1.3 * 1.3 * 0.8);
  }, 60_000);
  it("handheld: a still clip gains a small, smooth drift (no edges, no jumps)", async () => {
    const film = await cutFilm([await boxClip()], oneShot(cameraTiming("handheld", 2, seedOf("a"))), { size, hasAudio: [false] });
    expect(await frameCount(film)).toBe(48);
    const pos = await Promise.all(Array.from({ length: 12 }, (_, k) => frameAt(film, k * 4)));
    const xs = pos.map((p) => p.x), ys = pos.map((p) => p.y);
    expect(Math.max(...xs) - Math.min(...xs) + Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(0.5); // it moves
    for (const p of pos) { expect(Math.abs(p.x - 80)).toBeLessThan(5); expect(Math.abs(p.y - 45)).toBeLessThan(4); } // a little
    for (let k = 1; k < pos.length; k++) expect(Math.hypot(xs[k]! - xs[k - 1]!, ys[k]! - ys[k - 1]!)).toBeLessThan(2.5); // smooth
    // no black edge from the roll: the corners keep the frame's own black, so check the box is never cut by the crop
    for (const p of pos) expect(p.luma).toBeGreaterThan(pos[0]!.luma * 0.9);
  }, 60_000);
  it.skipIf(!brandFontFile())("social overlay: a text line in the lower third, the picture above untouched", async () => {
    const clip = await boxClip();
    const plain = await frameAt(await cutFilm([clip], oneShot(undefined), { size, hasAudio: [false] }), 20);
    let skipped: string | undefined;
    const film = await cutFilm([clip], oneShot(undefined, { overlay: { text: "Wait for it" } }), { size, hasAudio: [false], overlayText: (s) => { skipped = s; } });
    expect(skipped).toBeUndefined();
    expect(await frameCount(film)).toBe(48);
    const o = await frameAt(film, 20);
    const band = (raw: Buffer, y0: number, y1: number) => { let s = 0; for (let y = y0; y < y1; y++) for (let x = 0; x < 160; x++) s += raw[y * 160 + x]!; return s / ((y1 - y0) * 160); };
    expect(band(o.raw, 64, 84) - band(plain.raw, 64, 84)).toBeGreaterThan(1); // an 11 px line at this tiny size: sparse ink
    expect(Math.abs(band(o.raw, 0, 60) - band(plain.raw, 0, 60))).toBeLessThan(1);
  }, 60_000);
});
