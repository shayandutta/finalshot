import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PlannedText, ResolvedSpec, TextReading } from "@frameloop/shared";
import { chooseTextFallback, keyframeTextFallback, NO_TEXT_LINE, padBox, plannedNearStatic, regionOf, textBox, textDroppedBy, textStillWrong, withoutPlannedText, wrongMustRead, type TextFallbackRecord } from "../generation/textFallback";
import { TEXT_PROBLEM_PREFIX } from "../generation/textGate";
import { applyTextFallback, boxPx, captionLayer, captionRow, compositeKeyframe, fallbackFont, medianColour, overlayLineHeight, textFallbacksForFilm } from "./textFallback";
import { overlayTop, SAFE_ZONES } from "@frameloop/shared";

/** Gap #12: in-picture text fallback. Pure decisions + ffmpeg on generated frames / clips (lavfi, no people). $0. */
const dir = mkdtempSync(join(tmpdir(), "textfb-test-"));
const W = 480, H = 270;
// a grey wall with a white "sign" where the read-back box says the wrong words are (y 0.30-0.42, x 0.25-0.75)
const SIGN = `color=c=0x556677:s=${W}x${H}:r=24:d=1.5,drawbox=x=120:y=81:w=240:h=32:color=white:t=fill`;
const clip = (src: string, audio = false) => {
  const f = join(dir, `c${Math.random()}.mp4`);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", src, ...(audio ? ["-f", "lavfi", "-i", "sine=f=440:d=1.5", "-c:a", "aac", "-shortest"] : []), "-c:v", "libx264", "-pix_fmt", "yuv420p", f]);
  return readFileSync(f);
};
const png = (src: string) => { const f = join(dir, `p${Math.random()}.png`); execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", src, "-frames:v", "1", f]); return readFileSync(f); };
const save = (b: Buffer, ext = "mp4") => { const f = join(dir, `o${Math.random()}.${ext}`); writeFileSync(f, b); return f; };
const rgbFrame = (f: string, at = 0) => execFileSync("ffmpeg", ["-v", "error", "-ss", String(at), "-i", f, "-frames:v", "1", "-vf", `scale=${W}:${H},format=rgb24`, "-f", "rawvideo", "-"]);
const probe = (f: string) => JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type:format=duration", "-of", "json", f]).toString()) as { streams: { codec_type: string }[]; format: { duration: string } };
/** share of pixels in a pixel box that are dark (the composited letters on a white plate) */
const darkShare = (rgb: Buffer, b: { x: number; y: number; w: number; h: number }) => {
  let n = 0;
  for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) { const i = (y * W + x) * 3; if (rgb[i]! + rgb[i + 1]! + rgb[i + 2]! < 200) n++; }
  return n / (b.w * b.h);
};
/** TEXTFB_DUMP=<dir>: keep the drawn frames for a look by eye (the owner reviews visuals) */
const dump = (name: string, b: Buffer, ext = "png") => { if (process.env.TEXTFB_DUMP) writeFileSync(join(process.env.TEXTFB_DUMP, `${name}.${ext}`), b); };
const meanDiff = (a: Buffer, b: Buffer, box?: { x: number; y: number; w: number; h: number }) => {
  let s = 0, n = 0;
  for (let y = box?.y ?? 0; y < (box ? box.y + box.h : H); y++) for (let x = box?.x ?? 0; x < (box ? box.x + box.w : W); x++) for (let c = 0; c < 3; c++) { const i = (y * W + x) * 3 + c; s += Math.abs(a[i]! - b[i]!); n++; }
  return s / n;
};

const sign: PlannedText = { text: "OPEN DAILY", where: "sign", mustRead: true };
const misread: TextReading = { items: [{ text: "OPEM DALIY", where: "a shop sign", box: [300, 250, 420, 750] }] };
const spec = (over: Partial<ResolvedSpec> = {}) => ({ move: "static", intensity: "calm", text: [sign], ...over }) as ResolvedSpec;
const font = fallbackFont();

describe("gap #12: choosing the fallback (pure)", () => {
  it("boxes: the read-back's 0-1000 box as frame fractions, padded and clamped; bad boxes ignored", () => {
    expect(textBox([300, 250, 420, 750])).toEqual({ x: 0.25, y: 0.3, w: 0.5, h: expect.closeTo(0.12, 9) });
    expect(textBox([300, 250, 420])).toBeUndefined();
    expect(textBox([300, 750, 420, 250])).toBeUndefined();
    const p = padBox({ x: 0, y: 0.95, w: 0.5, h: 0.05 });
    expect(p.x).toBe(0);
    expect(p.y + p.h).toBeLessThanOrEqual(1);
    expect(boxPx({ x: 0.25, y: 0.3, w: 0.5, h: 0.12 }, W, H)).toEqual({ x: 120, y: 81, w: 240, h: 33 });
  });
  it("only wrong must-read lines count; the misread item close to the planned words gives the region", () => {
    expect(wrongMustRead([sign, { text: "SALE", where: "label", mustRead: false }], misread).map((t) => t.text)).toEqual(["OPEN DAILY"]);
    expect(wrongMustRead([sign], { items: [{ text: "OPEN DAILY" }] })).toEqual([]);
    expect(regionOf(sign, misread)).toBeDefined();
    expect(regionOf(sign, { items: [{ text: "TOTALLY DIFFERENT WORDS", box: [0, 0, 100, 100] }] })).toBeUndefined();
  });
  it("near-static = planned static camera, one move, not fast, no contact", () => {
    expect(plannedNearStatic(spec())).toBe(true);
    expect(plannedNearStatic(spec({ move: "push_in" }))).toBe(false);
    expect(plannedNearStatic(spec({ move2: "pan_left" }))).toBe(false);
    expect(plannedNearStatic(spec({ intensity: "fast" }))).toBe(false);
  });
  it("static + box -> composite; a moving camera or no box -> caption; text right -> nothing", () => {
    const a = chooseTextFallback(spec(), misread, 2)!;
    expect(a.kind).toBe("composite");
    expect(a.regions![0]!.text).toBe("OPEN DAILY");
    expect(a).toMatchObject({ text: ["OPEN DAILY"], where: ["sign"], plannedMove: "static", tries: 2 });
    const b = chooseTextFallback(spec({ move: "tracking", intensity: "brisk" }), misread, 2)!;
    expect(b.kind).toBe("caption");
    expect(b.reason).toMatch(/camera moves \(planned tracking, brisk\)/);
    expect(chooseTextFallback(spec(), { items: [] }, 2)!.kind).toBe("caption"); // unreadable: nothing to place a plate on
    expect(chooseTextFallback(spec(), { items: [{ text: "OPEN DAILY" }] }, 2)).toBeUndefined();
    expect(chooseTextFallback(spec({ text: undefined }), misread, 2)).toBeUndefined();
  });
  it("the no-writing redraw drops the planned text from the prompts; the video follows only a kept redraw", () => {
    const node = { id: "n", params: { spec: spec() } };
    expect((withoutPlannedText(node).params as { spec: ResolvedSpec }).spec.text).toEqual([]);
    expect((node.params.spec as ResolvedSpec).text).toHaveLength(1); // the node itself is not changed
    const noText = { params: { prompt: "x" } };
    expect(withoutPlannedText(noText)).toBe(noText);
    expect(NO_TEXT_LINE).toMatch(/No legible writing/);
    const rec = { kind: "caption", noTextRedraw: { kept: true, why: "" } } as TextFallbackRecord;
    expect(textDroppedBy(rec)).toBe(true);
    expect(textDroppedBy({ ...rec, noTextRedraw: { kept: false, why: "" } })).toBe(false);
    expect(textDroppedBy({ ...rec, kind: "composite" })).toBe(false);
    expect(textDroppedBy(undefined)).toBe(false);
  });
});

describe("gap #12: the keyframe step (fakes)", () => {
  const textProblem = `${TEXT_PROBLEM_PREFIX}the sign text is misspelled ("OPEM" for "OPEN")`;
  const kept = { ok: true, hard: false, problems: [textProblem], warnings: ["in-picture text still wrong after 2 tries: kept, flagged"], text: { problems: [textProblem], warnings: [], reading: misread } };
  const frame = { id: "kf", bytes: Buffer.from("frame") };
  it("text right, or no must-read text: untouched, no call", async () => {
    let calls = 0;
    const f = { redrawWithoutText: async () => { calls++; return { out: frame, gate: kept }; }, composite: async () => { calls++; return Buffer.alloc(0); } };
    const ok = { ...kept, problems: [], warnings: [] };
    expect(await keyframeTextFallback({ spec: spec(), picked: { out: frame, gate: ok }, tries: 2, ...f })).toEqual({ out: frame, gate: ok });
    expect(await keyframeTextFallback({ spec: spec({ text: [{ ...sign, mustRead: false }] }), picked: { out: frame, gate: kept }, tries: 2, ...f })).toEqual({ out: frame, gate: kept });
    expect(await keyframeTextFallback({ spec: spec(), picked: { out: frame, gate: { ...kept, ok: false } }, tries: 2, ...f })).toEqual({ out: frame, gate: { ...kept, ok: false } });
    expect(calls).toBe(0);
    expect(textStillWrong(kept)).toBe(true);
  });
  it("static: the keyframe is composited, no redraw", async () => {
    let redraws = 0;
    const r = await keyframeTextFallback({ spec: spec(), picked: { out: frame, gate: kept }, tries: 2, redrawWithoutText: async () => { redraws++; return { out: frame, gate: kept }; }, composite: async (b) => Buffer.concat([b, Buffer.from("+text")]) });
    expect(redraws).toBe(0);
    expect(r.out.bytes.toString()).toBe("frame+text");
    expect(r.record).toMatchObject({ kind: "composite", keyframeComposited: true });
  });
  it("moving: one no-writing redraw, kept when its only problems are text; a redraw that fails a real check is not kept", async () => {
    const moving = spec({ move: "pan_left" });
    const redrawn = { id: "kf2", bytes: Buffer.from("blank") };
    const good = { ...kept, ok: false, problems: [`${TEXT_PROBLEM_PREFIX}the sign text "OPEN DAILY" is not readable`], warnings: [], text: { problems: [], warnings: [], reading: { items: [] } } };
    const r = await keyframeTextFallback({ spec: moving, picked: { out: frame, gate: kept }, tries: 2, redrawWithoutText: async () => ({ out: redrawn, gate: good }), composite: async () => { throw new Error("not for a moving shot"); } });
    expect(r.out).toBe(redrawn);
    expect(r.gate.ok).toBe(true);
    expect(r.gate.problems).toEqual([]);
    expect(r.record).toMatchObject({ kind: "caption", noTextRedraw: { kept: true } });
    expect(r.record!.garbledMayShow).toBeUndefined();
    const bad = { ...good, hard: true, problems: ["people in frame: 2, planned 1"] };
    const r2 = await keyframeTextFallback({ spec: moving, picked: { out: frame, gate: kept }, tries: 2, redrawWithoutText: async () => ({ out: redrawn, gate: bad }), composite: async () => Buffer.alloc(0) });
    expect(r2.out).toBe(frame);
    expect(r2.record).toMatchObject({ kind: "caption", noTextRedraw: { kept: false }, garbledMayShow: true });
    expect(r2.record!.noTextRedraw!.why).toMatch(/people in frame/);
  });
  it("a failed keyframe composite keeps the frame and says so (assembly still composites the clip)", async () => {
    const r = await keyframeTextFallback({ spec: spec(), picked: { out: frame, gate: kept }, tries: 2, redrawWithoutText: async () => ({ out: frame, gate: kept }), composite: async () => { throw new Error("ffmpeg missing"); } });
    expect(r.out).toBe(frame);
    expect(r.record).toMatchObject({ kind: "composite", keyframeComposited: false, garbledMayShow: true });
  });
});

describe.skipIf(!font)("gap #12: ffmpeg on generated frames and clips", () => {
  const rec = chooseTextFallback(spec(), misread, 2)!;
  const signPx = boxPx(textBox([300, 250, 420, 750])!, W, H);
  it("keyframe composite: the planned words in the box, on a plate in the sign's own colour; the rest untouched", async () => {
    const before = png(SIGN);
    const after = await compositeKeyframe(before, rec.regions!);
    dump("keyframe-before", before);
    dump("keyframe-composited", after);
    const a = rgbFrame(save(before, "png")), b = rgbFrame(save(after, "png"));
    expect(darkShare(a, signPx)).toBe(0); // a blank white sign
    expect(darkShare(b, signPx)).toBeGreaterThan(0.05); // letters now
    expect(medianColour(b, W, signPx)).toBe("ffffff"); // the plate is the sign's white
    expect(meanDiff(a, b, { x: 0, y: 160, w: W, h: 110 })).toBe(0); // below the sign: unchanged
    await expect(compositeKeyframe(before, rec.regions!, { fontFile: null })).rejects.toThrow(/no brand font/);
  });
  it("clip composite on a still shot: the box measures near-still, every frame gets the words, audio and length kept", async () => {
    const input = clip(SIGN, true);
    const r = await applyTextFallback(input, rec, "s3");
    expect(r.applied).toMatchObject({ shot: "s3", planned: "composite", applied: "composite", text: ["OPEN DAILY"] });
    expect(r.applied.regionFlow![0]).toBeLessThan(0.06);
    const f = save(r.clip);
    expect(darkShare(rgbFrame(f, 0), signPx)).toBeGreaterThan(0.05);
    expect(darkShare(rgbFrame(f, 1.2), signPx)).toBeGreaterThan(0.05);
    const p = probe(f), q = probe(save(input));
    expect(p.streams.some((s) => s.codec_type === "audio")).toBe(true);
    expect(Math.abs(Number(p.format.duration) - Number(q.format.duration))).toBeLessThan(0.1);
  });
  it("clip composite where the box moves: measured above near-still -> the caption instead, flagged", async () => {
    const moving = clip(`testsrc2=s=${W}x${H}:r=24:d=1.5,scroll=h=0.02`);
    const r = await applyTextFallback(moving, rec, "s4");
    expect(r.applied.applied).toBe("caption");
    expect(r.applied.regionFlow![0]).toBeGreaterThanOrEqual(0.06);
    expect(r.applied.garbledMayShow).toBe(true);
    expect(r.applied.reason).toMatch(/box moves in the clip/);
  });
  it("caption: a lower-third plate with the words in the safe zone; the top of the frame untouched", async () => {
    const input = clip(SIGN);
    const capRec: TextFallbackRecord = { ...rec, kind: "caption", regions: undefined, noTextRedraw: { kept: true, why: "redrawn" } };
    const r = await applyTextFallback(input, capRec, "s5");
    expect(r.applied.applied).toBe("caption");
    dump("caption-clip", r.clip, "mp4");
    const a = rgbFrame(save(input), 1), b = rgbFrame(save(r.clip), 1);
    const layer = captionLayer("OPEN DAILY", font!, W, H)!;
    expect(layer.y + layer.height).toBeLessThanOrEqual(H);
    expect(layer.y / H).toBeGreaterThan(0.5);
    expect(meanDiff(a, b, { x: 0, y: 0, w: W, h: 100 })).toBeLessThan(1.5);
    expect(meanDiff(a, b, { x: layer.x, y: layer.y, w: layer.width, h: layer.height })).toBeGreaterThan(10);
  });
  it("no font: nothing drawn, recorded as no_text (the last resort)", async () => {
    const input = clip(SIGN);
    const capRec: TextFallbackRecord = { ...rec, kind: "caption", regions: undefined, noTextRedraw: { kept: true, why: "redrawn" } };
    const r = await applyTextFallback(input, capRec, "s6", { fontFile: null });
    expect(r.clip).toBe(input);
    expect(r.applied).toMatchObject({ planned: "caption", applied: "no_text" });
    expect(r.applied.reason).toMatch(/no brand font.*redrawn with no legible writing/);
  });
  it("the film step: only the shot whose keyframe job carries a record is touched; it is recorded per shot", async () => {
    const capRec: TextFallbackRecord = { ...rec, kind: "caption", regions: undefined, noTextRedraw: { kept: true, why: "redrawn" } };
    const reads: string[] = [];
    // a fake prisma: the edge from each video to its keyframe, the keyframe's latest succeeded job (no DB)
    const prisma = {
      edge: { findFirst: async (a: { where: { toNodeId: string } }) => { reads.push(a.where.toNodeId); return { fromNodeId: `kf-${a.where.toNodeId}` }; } },
      job: { findFirst: async (a: { where: { nodeId: string } }) => ({ request: a.where.nodeId === "kf-v1" ? { gate: [], textFallback: capRec } : { gate: [] } }) },
    };
    const a = clip(SIGN), b = clip(SIGN);
    const clips = [a, b];
    const applied = await textFallbacksForFilm({ prisma } as never, "p1", [{ id: "v1", planKey: "s1" }, { id: "v2", planKey: "s2" }], clips);
    expect(reads).toEqual(["v1", "v2"]);
    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({ shot: "s1", planned: "caption", applied: "caption", text: ["OPEN DAILY"] });
    expect(clips[0]).not.toBe(a);
    expect(clips[1]).toBe(b);
  });
});

describe("Leftovers L2: a caption never collides with a planned social text overlay on the same shot", () => {
  const capRec = (): TextFallbackRecord => ({ ...chooseTextFallback(spec(), misread, 2)!, kind: "caption", regions: undefined, noTextRedraw: { kept: true, why: "redrawn" } });
  const overlapRows = (a: { y: number; height: number }, b: { y: number; height: number }) => a.y < b.y + b.height && b.y < a.y + a.height;
  it("captionRow (pure): no overlay = the lower row; same words = one block; else the row above the overlay; no room = the safe zone's top row", () => {
    expect(captionRow(W, H, 30, "OPEN DAILY").row).toBe("lower");
    expect(captionRow(W, H, 30, "OPEN DAILY", { text: "Open daily!", lineH: 22 }).row).toBe("merged");
    expect(captionRow(W, H, 30, "OPEN DAILY", { text: "We are open daily from 9", lineH: 22 }).row).toBe("merged");
    const above = captionRow(W, H, 30, "OPEN DAILY", { text: "Fresh bread every morning", lineH: 22 });
    expect(above.row).toBe("above_overlay");
    const overlayY = Math.round(H * overlayTop(W, H, 22));
    expect(above.topPx! + 30).toBeLessThan(overlayY); // the caption ends above the overlay line
    expect(above.topPx!).toBeGreaterThanOrEqual(Math.round(H * SAFE_ZONES["16:9"]!.top));
    // a caption too tall to fit above the overlay inside the safe zone goes to the zone's top row
    const top = captionRow(W, H, 190, "OPEN DAILY", { text: "Fresh bread every morning", lineH: 22 });
    expect(top).toEqual({ row: "top", topPx: Math.round(H * SAFE_ZONES["16:9"]!.top) });
    // tall (9:16) frames: the same rule inside their own safe zone
    const tall = captionRow(720, 1280, 90, "OPEN DAILY", { text: "Fresh bread", lineH: 78 });
    expect(tall.row).toBe("above_overlay");
    expect(tall.topPx! + 90).toBeLessThan(Math.round(1280 * overlayTop(720, 1280, 78)));
  });
  it("ffmpeg frames: with an overlay planned the caption is drawn in the row above it, and the overlay's row is left untouched", async () => {
    const input = clip(SIGN);
    const overlayText = "Fresh bread every morning";
    const r = await applyTextFallback(input, capRec(), "s7", { overlay: { text: overlayText, fontFile: font! } });
    expect(r.applied).toMatchObject({ applied: "caption", captionRow: "above_overlay" });
    dump("caption-above-overlay", r.clip, "mp4");
    const lineH = overlayLineHeight(overlayText, W, H, font!)!;
    const cap = captionLayer("OPEN DAILY", font!, W, H, { text: overlayText, lineH })!;
    const overlayRow = { y: Math.round(H * overlayTop(W, H, lineH)), height: lineH };
    expect(overlapRows(cap, overlayRow)).toBe(false);
    // the old lower-row caption WOULD have collided with the overlay (the reason for this rule)
    expect(overlapRows(captionLayer("OPEN DAILY", font!, W, H)!, overlayRow)).toBe(true);
    const a = rgbFrame(save(input), 1), b = rgbFrame(save(r.clip), 1);
    expect(meanDiff(a, b, { x: cap.x, y: cap.y, w: cap.width, h: cap.height })).toBeGreaterThan(10);
    expect(meanDiff(a, b, { x: 0, y: overlayRow.y, w: W, h: Math.min(overlayRow.height, H - overlayRow.y) })).toBeLessThan(1.5);
  });
  it("ffmpeg frames: the overlay already says the words -> one block (the overlay), the clip is not touched", async () => {
    const input = clip(SIGN);
    const r = await applyTextFallback(input, capRec(), "s8", { overlay: { text: "Open daily", fontFile: font! } });
    expect(r.clip).toBe(input);
    expect(r.applied).toMatchObject({ applied: "caption", captionRow: "merged" });
    expect(r.applied.reason).toMatch(/one block/);
  });
  it("the film step reads the plan's overlays: the shot with one gets the caption above it, recorded", async () => {
    const prisma = {
      edge: { findFirst: async (a: { where: { toNodeId: string } }) => ({ fromNodeId: `kf-${a.where.toNodeId}` }) },
      job: { findFirst: async () => ({ request: { gate: [], textFallback: capRec() } }) },
      quickstartSession: { findFirst: async () => ({ plan: { overlays: [{ shotId: "s1", text: "Fresh bread every morning" }] } }) },
    };
    const clips = [clip(SIGN), clip(SIGN)];
    const applied = await textFallbacksForFilm({ prisma } as never, "p1", [{ id: "v1", planKey: "s1" }, { id: "v2", planKey: "s2" }], clips);
    expect(applied.map((x) => [x.shot, x.captionRow])).toEqual([["s1", "above_overlay"], ["s2", "lower"]]);
  });
});
