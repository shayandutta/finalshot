import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cameraAt, cardLayout, DEPTH, MotionScene, splitLayout, type MotionSceneInput } from "@frameloop/shared";
import { positionExprs, renderScene, sceneLayers } from "./motion";
import { LINE_ICON_NAMES } from "./motionIcons";
import { blank, blit, iconSlot } from "./motionRaster";

/**
 * Gap #13 on generated media only (lavfi test patterns, no people). $0. Blur-behind glass, parallax depth, the
 * perspective tilt, and the default-off guarantee. MOTION_SHEET_DIR=<dir> keeps frames + a contact sheet to look at.
 */
const dir = mkdtempSync(join(tmpdir(), "motion-depth-"));
const SHEET = process.env.MOTION_SHEET_DIR;
const kit = { colours: { primary: "6c4cf0", secondary: "b9a8ff", text: "1c1a17", bg: "f4f1fb" }, font: "inter-tight" as const };
const W = 1280, H = 720, FPS = 24;

/** a busy still frame (high local variance everywhere): testsrc2 + noise, as PNG */
const busyFrame = (() => {
  const f = join(dir, "busy.png");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=s=${W}x${H}:r=1`, "-vf", "noise=alls=40:allf=u", "-frames:v", "1", f]);
  return readFileSync(f);
})();
const save = (b: Buffer, name: string) => { const f = join(dir, `${name}.mp4`); writeFileSync(f, b); return f; };
/** the frame at `t` as 8-bit gray, W x H */
const grayAt = (file: string, t: number): Uint8Array => new Uint8Array(execFileSync("ffmpeg", ["-v", "error", "-ss", String(t), "-i", file, "-frames:v", "1", "-vf", "format=gray", "-f", "rawvideo", "-"], { maxBuffer: 1 << 26 }));
/** mean local variance (3x3 Laplacian-ish: pixel minus its right / down neighbours) over a rect: texture, not tone */
const texture = (g: Uint8Array, x0: number, y0: number, w: number, h: number): number => {
  let s = 0, n = 0;
  for (let y = y0; y < y0 + h - 1; y++) for (let x = x0; x < x0 + w - 1; x++) { const v = g[y * W + x]!; s += (v - g[y * W + x + 1]!) ** 2 + (v - g[(y + 1) * W + x]!) ** 2; n++; }
  return s / n;
};
const mean = (g: Uint8Array, x0: number, y0: number, w: number, h: number) => { let s = 0; for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) s += g[y * W + x]!; return s / (w * h); };
/** best (dx, dy) moving the patch at (x, y, s x s) of frame a onto frame b (sum of abs differences, +-r px) */
const shift = (a: Uint8Array, b: Uint8Array, x: number, y: number, s: number, r: number): [number, number] => {
  let best = Infinity, bd: [number, number] = [0, 0];
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
    let sad = 0;
    for (let j = 0; j < s && sad < best; j += 2) for (let i = 0; i < s; i += 2) sad += Math.abs(a[(y + j) * W + x + i]! - b[(y + j + dy) * W + x + i + dx]!);
    if (sad < best) { best = sad; bd = [dx, dy]; }
  }
  return bd;
};
const frames: { name: string; file: string; t: number }[] = [];
const keep = (name: string, file: string, t: number) => frames.push({ name, file, t });

describe("gap #13: off by default (the original scenes are untouched)", () => {
  it("the original scenes have no depth / group / push / pan layers and no effects record", () => {
    for (const s of [
      { kind: "headline", lines: ["Hi there"] },
      { kind: "card", title: "T", rows: [{ text: "a", icon: "bolt" }] },
      { kind: "split", lines: ["Hi"] },
      { kind: "logo_sting", name: "N" },
    ] as MotionSceneInput[]) {
      const r = sceneLayers(MotionScene.parse(s), { width: W, height: H, fps: FPS, audio: false, kit: null }, null);
      expect(r.solidBase).toBeUndefined();
      expect(r.effects).toBeUndefined();
      for (const l of r.layers) expect([l.pan, l.push, l.group, l.noFade]).toEqual([undefined, undefined, undefined, undefined]);
    }
  });
  it("position expressions without pan are the original strings", () => {
    const p = positionExprs({ x: 10, y: 20, inAt: 0, dy: 30 });
    expect(p.x).toBe("10+0");
    expect(p.y).toBe("20+30*(1-(1-pow(1-clip((t-0.000)/0.550,0,1),3)))+0");
    expect(positionExprs({ x: 10, y: 20, inAt: 0, pan: { amp: 5, sec: 2 } }).x).toBe("10+0+-5.00*(-1+2*pow(clip(t/2.000,0,1),2)*(3-2*clip(t/2.000,0,1)))");
  });
});

describe("gap #13: blur-behind glass", () => {
  it("the card frosts the live footage behind it: low texture under the card at the hold, footage texture around it, none of it before the entrance", async () => {
    const scene: MotionSceneInput = { kind: "card", title: "Ship faster", rows: [], glass: "blur", sec: 3 };
    const { clip, record } = await renderScene(scene, { width: W, height: H, fps: FPS, audio: false, kit, footage: { file: busyFrame, still: true } });
    expect(record.effects).toEqual(["blur_glass", "footage_backdrop"]);
    const f = save(clip, "blur");
    keep("blur-glass-footage", f, 2.2);
    const L = cardLayout(W, H, 0);
    // a patch inside the panel, below the title (no type there), and the same patch size outside the card
    const px = L.panel.x + Math.round(L.panel.w * 0.55), py = L.panel.y + Math.round(L.panel.h * 0.62), s = Math.round(Math.min(L.panel.w * 0.3, L.panel.h * 0.25));
    const hold = grayAt(f, 2.2), start = grayAt(f, 0);
    const under = texture(hold, px, py, s, s), before = texture(start, px, py, s, s), around = texture(hold, 20, 20, s, s);
    expect(before).toBeGreaterThan(100); // the busy footage, untouched before the card arrives
    expect(around).toBeGreaterThan(100); // the footage around the card stays sharp
    expect(under).toBeLessThan(before * 0.1); // frosted under the card
    // the glass lifts what it covers (white fill + brightness): lighter under the card than the footage there was
    expect(mean(hold, px, py, s, s)).toBeGreaterThan(mean(start, px, py, s, s) + 15);
  }, 120_000);

  it("without footage it frosts the brand background, as one card group", async () => {
    const { clip, record } = await renderScene({ kind: "card", title: "Plan less", rows: [{ text: "Cloud sync", icon: "cloud" }, { text: "Bank-level security", icon: "security" }], glass: "blur", iconStyle: "line", sec: 2.5 }, { width: W, height: H, fps: FPS, audio: false, kit });
    expect(record.effects).toEqual(["blur_glass"]);
    expect(record.layers).toBe(1);
    keep("blur-glass-brand-bg", save(clip, "blur-bg"), 1.8);
  }, 120_000);
});

describe("gap #13: parallax depth", () => {
  it("split with depth: the footage plane and the words move different distances, nearer further, both against the camera", async () => {
    const sec = 3.5;
    const { clip, record } = await renderScene({ kind: "split", lines: ["Made for teams", "who ship"], footageSide: "left", depth: true, sec }, { width: W, height: H, fps: FPS, audio: false, kit, footage: { file: busyFrame, still: true } });
    expect(record.effects).toEqual(["depth"]);
    const f = save(clip, "split-depth");
    keep("split-depth", f, 2.4);
    const t1 = 1.4, t2 = 2.4;
    const a = grayAt(f, t1), b = grayAt(f, t2);
    const L = splitLayout(W, H, "left");
    const fs = 96;
    const footMove = shift(a, b, Math.round(L.footage.x + L.footage.w / 2 - fs / 2), Math.round(L.footage.y + L.footage.h / 2 - fs / 2), fs, 45);
    // the words: the most textured patch in the text area at t1
    let wx = 0, wy = 0, wt = -1;
    for (let y = L.text.y + 60; y < L.text.y + L.text.h - 160; y += 16) for (let x = L.text.x + 60; x < L.text.x + L.text.w - 160; x += 16) { const v = texture(a, x, y, 96, 96); if (v > wt) { wt = v; wx = x; wy = y; } }
    const wordMove = shift(a, b, wx, wy, 96, 45);
    const cam = cameraAt(t2, sec) - cameraAt(t1, sec);
    const expect1 = (k: "mid" | "near") => -DEPTH[k] * W * cam;
    expect(footMove[0]).toBeLessThan(0);
    expect(wordMove[0]).toBeLessThan(footMove[0]); // nearer: further
    expect(Math.abs(footMove[0] - expect1("mid"))).toBeLessThanOrEqual(3);
    expect(Math.abs(wordMove[0] - expect1("near"))).toBeLessThanOrEqual(3);
    expect(footMove[1]).toBeLessThan(0); // the vertical share
  }, 120_000);

  it("headline with depth and card with depth (tilt) render at the film's size and length", async () => {
    for (const [name, scene] of [
      ["headline-depth", { kind: "headline", lines: ["Stop losing hours", "to busywork"], accent: 1, depth: true, sec: 3 }],
      ["card-depth-tilt", { kind: "card", title: "This week", rows: [{ text: "12 hours saved", icon: "clock" }, { text: "Delivered in a day", icon: "delivery" }, { text: "Team happier", icon: "team" }], depth: true, sec: 3 }],
      ["card-depth-blur-footage", { kind: "card", title: "Your money, safe", rows: [{ text: "Instant transfers", icon: "money" }, { text: "Locked by default", icon: "lock" }], glass: "blur", depth: true, from: "right", sec: 3 }],
    ] as [string, MotionSceneInput][]) {
      const footage = name.includes("footage") ? { file: busyFrame, still: true } : undefined;
      const { clip, record } = await renderScene(scene, { width: W, height: H, fps: FPS, audio: false, kit, ...(footage ? { footage } : {}) });
      expect(record.effects).toContain("depth");
      const f = save(clip, name);
      const j = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=width,height:format=duration", "-of", "json", f]).toString()) as { streams: { width: number; height: number }[]; format: { duration: string } };
      expect([j.streams[0]!.width, j.streams[0]!.height]).toEqual([W, H]);
      expect(Math.abs(Number(j.format.duration) - 3)).toBeLessThan(0.15);
      keep(name, f, 0.9);
      keep(name, f, 2.3);
    }
    // the tilt: the card's right edge is shorter than its left at the end of the move (camera +1: the right edge shrinks)
    const f = join(dir, "card-depth-tilt.mp4");
    const g = grayAt(f, 2.3), L = cardLayout(W, H, 3);
    const colHeight = (x: number) => { let n = 0; for (let y = 0; y < H; y++) if (g[y * W + x]! > 246) n++; return n; };
    const panX = Math.round(-DEPTH.near * W * cameraAt(2.3, 3));
    expect(colHeight(L.panel.x + panX + 12)).toBeGreaterThan(colHeight(L.panel.x + L.panel.w + panX - 12) + 4);
  }, 240_000);

  it.runIf(!!SHEET)("contact sheet of the new effects (MOTION_SHEET_DIR)", () => {
    mkdirSync(SHEET!, { recursive: true });
    const pngs = frames.map((fr, i) => {
      const p = join(SHEET!, `${String(i).padStart(2, "0")}-${fr.name}-${fr.t}s.png`);
      execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", String(fr.t), "-i", fr.file, "-frames:v", "1", p]);
      return p;
    });
    const cols = 3, rows = Math.ceil(pngs.length / cols);
    const ins = pngs.flatMap((p) => ["-i", p]);
    const scaled = pngs.map((_, i) => `[${i}:v]scale=640:360,drawbox=x=0:y=0:w=640:h=360:color=white@0.6:t=2[s${i}]`).join(";");
    const blanks = rows * cols - pngs.length;
    const fill = Array.from({ length: blanks }, (_, k) => `color=c=gray:s=640x360:d=1[b${k}]`).join(";");
    const layout = Array.from({ length: rows * cols }, (_, i) => `${(i % cols) * 640}_${Math.floor(i / cols) * 360}`).join("|");
    const labels = [...pngs.map((_, i) => `[s${i}]`), ...Array.from({ length: blanks }, (_, k) => `[b${k}]`)].join("");
    execFileSync("ffmpeg", ["-v", "error", "-y", ...ins, "-filter_complex", `${scaled}${blanks ? ";" + fill : ""};${labels}xstack=inputs=${rows * cols}:layout=${layout}[v]`, "-map", "[v]", "-frames:v", "1", join(SHEET!, "contact-sheet.png")]);
    expect(pngs.length).toBeGreaterThan(5);
    // every line icon in a card-row slot, 10 per row, at 64 px
    const cell = 80, per = 10, sheet = blank(per * cell, Math.ceil(LINE_ICON_NAMES.length / per) * cell);
    sheet.rgba.fill(244);
    LINE_ICON_NAMES.forEach((name, i) => blit(sheet, iconSlot(name, 64, [108, 76, 240], [255, 255, 255], "line"), (i % per) * cell + 8, Math.floor(i / per) * cell + 8));
    const raw = join(dir, "icons.rgba");
    writeFileSync(raw, sheet.rgba);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${sheet.width}x${sheet.height}`, "-i", raw, "-frames:v", "1", join(SHEET!, "icons.png")]);
  }, 60_000);
});
