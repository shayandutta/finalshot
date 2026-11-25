import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cardLayout, headlineLayout, motionPalette, splitLayout, stingLayout, hexRgb, type MotionSceneInput } from "@frameloop/shared";
import { easeOut, insertGraphics, insertGraphicsTimed, piecesFor, positionExprs, renderScene } from "./motion";
import { blank, blit, glassPanel, roundedRectSdf } from "./motionRaster";

/** Ads gap #9 on generated media only (lavfi colours / test patterns, no people). $0. */
const dir = mkdtempSync(join(tmpdir(), "motion-test-"));
const SHEET = process.env.MOTION_SHEET_DIR; // set to keep a frame of each scene for a look by eye
const synth = (w: number, h: number, sec: number, audio: boolean, fps = 24, src = "testsrc2") => {
  const f = join(dir, `s${w}x${h}${audio}${fps}${src}.mp4`);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `${src}=s=${w}x${h}:r=${fps}:d=${sec}`, ...(audio ? ["-f", "lavfi", "-i", `sine=f=440:d=${sec}`, "-c:a", "aac", "-shortest"] : []), "-c:v", "libx264", "-pix_fmt", "yuv420p", f]);
  return readFileSync(f);
};
const info = (b: Buffer) => {
  const f = join(dir, `p${Math.random()}.mp4`);
  writeFileSync(f, b);
  const j = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height,r_frame_rate:format=duration", "-of", "json", f]).toString()) as { streams: { codec_type: string; width?: number; height?: number; r_frame_rate?: string }[]; format: { duration: string } };
  const v = j.streams.find((s) => s.codec_type === "video")!;
  const [n, d] = v.r_frame_rate!.split("/").map(Number);
  return { width: v.width!, height: v.height!, fps: n! / d!, duration: Number(j.format.duration), audio: j.streams.some((s) => s.codec_type === "audio"), file: f };
};
/** mean RGB of a 4x4 patch at (x, y) of the frame at `t` */
const pixel = (file: string, t: number, x: number, y: number): number[] => {
  const raw = execFileSync("ffmpeg", ["-v", "error", "-ss", String(t), "-i", file, "-frames:v", "1", "-vf", `crop=4:4:${Math.round(x / 2) * 2}:${Math.round(y / 2) * 2},format=rgb24`, "-f", "rawvideo", "-"]);
  const m = [0, 0, 0];
  for (let i = 0; i < raw.length; i += 3) for (let k = 0; k < 3; k++) m[k]! += raw[i + k]! / (raw.length / 3);
  return m.map(Math.round);
};
const dist = (a: number[], b: number[]) => Math.hypot(...a.map((v, i) => v - b[i]!));
/** the largest colour distance from `ref` along a 2 px band (row y, x0..x1) of the frame at `t`: type crosses it */
const bandMax = (file: string, t: number, y: number, x0: number, x1: number, ref: number[]): number => {
  const w = Math.round((x1 - x0) / 2) * 2;
  const raw = execFileSync("ffmpeg", ["-v", "error", "-ss", String(t), "-i", file, "-frames:v", "1", "-vf", `crop=${w}:2:${Math.round(x0 / 2) * 2}:${Math.round(y / 2) * 2},format=rgb24`, "-f", "rawvideo", "-"]);
  let best = 0;
  for (let i = 0; i < raw.length; i += 3) best = Math.max(best, dist([raw[i]!, raw[i + 1]!, raw[i + 2]!], ref));
  return best;
};
const keep = (name: string, file: string, t: number) => {
  if (!SHEET) return;
  mkdirSync(SHEET, { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", String(t), "-i", file, "-frames:v", "1", join(SHEET, `${name}.png`)]);
};
const kit = { colours: { primary: "6c4cf0", secondary: "b9a8ff", text: "1c1a17", bg: "f4f1fb" }, font: "instrument-serif" as const };

describe("gap #9 motion graphics: rasters and expressions (pure)", () => {
  it("rounded-rect SDF: inside negative, outside positive, corners rounded", () => {
    expect(roundedRectSdf(50, 50, 0, 0, 100, 100, 10)).toBeLessThan(0);
    expect(roundedRectSdf(150, 50, 0, 0, 100, 100, 10)).toBeGreaterThan(0);
    expect(roundedRectSdf(1, 1, 0, 0, 100, 100, 10)).toBeGreaterThan(0); // the cut corner
  });
  it("glass panel: see-through fill inside, soft shadow outside, transparent far out", () => {
    const { img, margin } = glassPanel(200, 100, 16);
    const a = (x: number, y: number) => img.rgba[(y * img.width + x) * 4 + 3]!;
    expect(a(margin + 100, margin + 50)).toBeGreaterThan(120);
    expect(a(margin + 100, margin + 50)).toBeLessThan(230);
    expect(a(margin + 100, margin + 100 + 4)).toBeGreaterThan(0); // shadow under the bottom edge
    expect(a(0, 0)).toBe(0);
  });
  it("blit composites straight alpha", () => {
    const d = blank(2, 1); d.rgba.set([0, 0, 255, 255, 0, 0, 255, 255]);
    const s = blank(1, 1); s.rgba.set([255, 0, 0, 128]);
    blit(d, s, 1, 0);
    expect([...d.rgba.subarray(4, 8)]).toEqual([128, 0, 127, 255]);
  });
  it("easing and position expressions: eased in from the offset, riding the panel", () => {
    expect(easeOut(0.1, 0.5)).toBe("(1-pow(1-clip((t-0.100)/0.500,0,1),3))");
    const p = positionExprs({ x: 10, y: 20, inAt: 0, dy: 30, ride: { x: 0, y: 0, inAt: 0.1, dx: 5 } });
    expect(p.x).toContain("10+0+5*(1-");
    expect(p.y).toContain("20+30*(1-");
  });
  it("pieces: the film cut around the inserts, same-moment inserts in plan order, an end insert last", () => {
    expect(piecesFor(10, [{ atSec: 4 }, { atSec: 10 }, { atSec: 4 }])).toEqual([{ film: [0, 4] }, { graphic: 0 }, { graphic: 2 }, { film: [4, 10] }, { graphic: 1 }]);
    expect(piecesFor(10, [])).toEqual([{ film: [0, 10] }]);
  });
});

const SCENES: { name: string; scene: MotionSceneInput; probe: (W: number, H: number) => [number, number] }[] = [
  { name: "headline", scene: { kind: "headline", lines: ["Stop losing hours", "to busywork"], accent: 1, sec: 2.5 }, probe: (W, H) => { const L = headlineLayout(W, H, 2); return [L.cx, L.cy - L.lineGap / 2]; } },
  { name: "card", scene: { kind: "card", title: "This week", rows: [{ text: "12 hours saved", icon: "check" }, { text: "3 launches shipped", icon: "bolt" }, { text: "Team happier", icon: "star" }], sec: 3 }, probe: (W, H) => { const L = cardLayout(W, H, 3); return [L.panel.x + L.panel.w - L.pad / 2, L.panel.y + L.panel.h - L.pad / 2]; } },
  { name: "split", scene: { kind: "split", lines: ["Made for teams", "who ship"], footageSide: "left", sec: 3 }, probe: (W, H) => { const L = splitLayout(W, H, "left"); return [L.footage.x + L.footage.w / 2, L.footage.y + L.footage.h / 2]; } },
  { name: "sting", scene: { kind: "logo_sting", name: "Northfield", tagline: "Work, lighter.", sec: 2.5 }, probe: (W, H) => { const L = stingLayout(W, H, true); return [L.logo.x + L.logo.w / 2, L.logo.y + L.logo.h / 2]; } },
];

describe("gap #9 motion graphics: every scene renders at the film's size / fps / length", () => {
  for (const [W, H, fps] of [[1280, 720, 24], [720, 1280, 30]] as const) {
    for (const s of SCENES) {
      it(`${s.name} ${W}x${H}@${fps}`, async () => {
        const footage = s.scene.kind === "split" ? { file: synth(640, 360, 3, false, 24, "testsrc"), still: false } : undefined;
        const { clip, record } = await renderScene(s.scene, { width: W, height: H, fps, audio: true, kit, ...(footage ? { footage } : {}) });
        const m = info(clip);
        expect([m.width, m.height, m.fps, m.audio]).toEqual([W, H, fps, true]);
        expect(m.duration).toBeGreaterThan(s.scene.sec! - 0.1);
        expect(m.duration).toBeLessThan(s.scene.sec! + 0.15);
        expect(record.textSkipped).toBeUndefined(); // the text raster drew the words
        expect(record.words).toBeGreaterThan(0);
        // the element is drawn: the probe point differs from the background corner once the entrance is done
        const [x, y] = s.probe(W, H);
        const t = s.scene.sec! - 0.6;
        keep(`${s.name}-${W}x${H}`, m.file, t);
        const bgPx = pixel(m.file, t, 4, Math.round(H * 0.5));
        if (s.name === "headline" || s.name === "sting") expect(bandMax(m.file, t, y, W * 0.1, W * 0.9, bgPx)).toBeGreaterThan(60); // the type
        else expect(dist(pixel(m.file, t, x, y), bgPx)).toBeGreaterThan(s.name === "card" ? 6 : 20); // the panel / the footage
      }, 90_000);
    }
  }

  it("headline: words animate in (the centre is background at t=0, type by the hold)", async () => {
    const { clip } = await renderScene({ kind: "headline", lines: ["Plan less", "make more"], sec: 2 }, { width: 640, height: 360, fps: 24, audio: false, kit: null });
    const m = info(clip);
    expect(m.audio).toBe(false);
    const bg = motionPalette(null).bg;
    expect(dist(pixel(m.file, 0, 316, 176), hexRgb(bg))).toBeLessThan(25);
  }, 90_000);

  it("logo sting with a logo image scales in on the brand colour", async () => {
    const logoFile = join(dir, "logo.png");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=white:s=400x160", "-frames:v", "1", logoFile]);
    const { clip, record } = await renderScene({ kind: "logo_sting", tagline: "Work, lighter." }, { width: 1280, height: 720, fps: 24, audio: false, kit, logo: readFileSync(logoFile) });
    const m = info(clip);
    expect(record.layers).toBe(2);
    const L = stingLayout(1280, 720, true);
    expect(dist(pixel(m.file, 2, L.logo.x + L.logo.w / 2, L.logo.y + L.logo.h / 2), [255, 255, 255])).toBeLessThan(20);
    expect(dist(pixel(m.file, 2, 4, 360), hexRgb(kit.colours.primary))).toBeLessThan(60); // the brand colour behind
    keep("sting-logo-1280x720", m.file, 2);
  }, 90_000);
});

describe("gap #9 motion graphics: joined into live action", () => {
  it("dissolve in the middle + push at the end: length = film + graphics - overlaps, audio kept, size / fps kept", async () => {
    const film = synth(640, 360, 4, true);
    const a = await renderScene({ kind: "headline", lines: ["Hello"], sec: 1.5 }, { width: 640, height: 360, fps: 24, audio: true, kit });
    const b = await renderScene({ kind: "logo_sting", name: "Northfield", sec: 1.5 }, { width: 640, height: 360, fps: 24, audio: true, kit });
    const out = await insertGraphics(film, [{ atSec: 2, clip: a.clip, sec: 1.5, transition: "dissolve" }, { atSec: 4, clip: b.clip, sec: 1.5, transition: "push" }]);
    const m = info(out);
    expect([m.width, m.height, m.fps, m.audio]).toEqual([640, 360, 24, true]);
    // 4 + 1.5 + 1.5 - 3 joins x 0.4 s
    expect(m.duration).toBeGreaterThan(4 + 3 - 1.2 - 0.12);
    expect(m.duration).toBeLessThan(4 + 3 - 1.2 + 0.12);
    // mid-headline (film 2.0 s - 0.4 + 0.75) is the graphic's lavender, not the test pattern
    expect(dist(pixel(m.file, 2.4, 8, 8), hexRgb(kit.colours.bg))).toBeLessThan(40);
    keep("join-dissolve", m.file, 1.75);
  }, 120_000);

  it("a cut joins without overlap; no inserts -> the same film", async () => {
    const film = synth(320, 240, 2, false);
    expect(await insertGraphics(film, [])).toBe(film);
    const g = await renderScene({ kind: "headline", lines: ["Hi"], sec: 1 }, { width: 320, height: 240, fps: 24, audio: false, kit });
    const m = info(await insertGraphics(film, [{ atSec: 1, clip: g.clip, sec: 1, transition: "cut" }]));
    expect(m.duration).toBeGreaterThan(2.9);
    expect(m.duration).toBeLessThan(3.1);
  }, 90_000);

  it("insertGraphicsTimed: where each segment lands in the output (cut and dissolve overlaps)", async () => {
    const film = synth(320, 240, 4, false);
    const g = await renderScene({ kind: "headline", lines: ["Hi"], sec: 1 }, { width: 320, height: 240, fps: 24, audio: false, kit });
    const cut = await insertGraphicsTimed(film, [{ atSec: 1, clip: g.clip, sec: 1, transition: "cut" }, { atSec: 3, clip: g.clip, sec: 1, transition: "cut" }]);
    expect(cut.ranges).toEqual([[1, 2], [4, 5]]);
    const dis = await insertGraphicsTimed(film, [{ atSec: 2, clip: g.clip, sec: 1, transition: "dissolve" }]);
    expect(dis.ranges).toEqual([[1.6, 2.6]]); // overlaps the shot before by 0.4 s
  }, 90_000);

  /** mean volume (dB) of the film's sound between t0 and t1 (volumedetect); -91 = digital silence */
  const meanDb = (file: string, t0: number, t1: number): number => {
    const r = spawnSync("ffmpeg", ["-v", "info", "-ss", String(t0), "-t", String(t1 - t0), "-i", file, "-vn", "-af", "volumedetect", "-f", "null", "-"]);
    const m = /mean_volume: (-?[\d.]+) dB/.exec(r.stderr.toString());
    return m ? Number(m[1]) : -91;
  };

  it("sound under graphics: the film's own sound (a tone) carries on looped, not silence; the film's sound after it is kept", async () => {
    const film = synth(320, 240, 4, true); // 440 Hz tone under a test pattern
    const g = await renderScene({ kind: "headline", lines: ["Hi"], sec: 1.5 }, { width: 320, height: 240, fps: 24, audio: true, kit });
    const out = info(await insertGraphics(film, [{ atSec: 2, clip: g.clip, sec: 1.5, transition: "cut" }]));
    expect(out.duration).toBeGreaterThan(5.4);
    // the graphic sits at 2.0-3.5 s (a cut): its middle is not silent
    expect(meanDb(out.file, 2.2, 3.3)).toBeGreaterThan(-45);
    // the tone after the graphic is the film's own level (the tail under the graphic is quieter: GRAPHICS_SOUND.tailDb)
    expect(meanDb(out.file, 3.7, 5.3)).toBeGreaterThan(meanDb(out.file, 2.2, 3.3));
    // the old behaviour for reference: the graphic's own track is silence
    expect(meanDb(info(g.clip).file, 0.2, 1.3)).toBeLessThan(-80);
  }, 90_000);

  it("sound under graphics: with a music bed, the bed carries on through the segment (a film with a silent track)", async () => {
    const f = join(dir, "silent-track.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x240:r=24:d=4", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", f]);
    const bedFile = join(dir, "bed.flac");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=220:d=4", "-ac", "2", bedFile]);
    const g = await renderScene({ kind: "headline", lines: ["Hi"], sec: 1.5 }, { width: 320, height: 240, fps: 24, audio: true, kit });
    // inserted at 3.0 s: the bed runs 3.0-4.5 s of its time (past its 4 s end: looped)
    const out = info(await insertGraphics(readFileSync(f), [{ atSec: 3, clip: g.clip, sec: 1.5, transition: "dissolve" }], { bed: readFileSync(bedFile) }));
    expect(meanDb(out.file, 2.0, 2.4)).toBeLessThan(-80); // the film's own (silent) sound before it, untouched
    expect(meanDb(out.file, 2.9, 3.8)).toBeGreaterThan(-35); // the bed under the graphic
  }, 90_000);
});
