/**
 * Action motion item 2 (docs/ACTION_MOTION_PLAN.md): contact-aware cuts and model-agnostic clip lengths. Pure EDL
 * tests on synthetic measures ($0, no ffmpeg).
 */
import { describe, expect, it } from "vitest";
import { ACTION_TUNING } from "@frameloop/shared";
import { buildEdl, CONTACT_MOTION_FLOOR, contactLimits, contactWindow, entryStarts, filmContacts, FILM_FPS, formatEdl, handleSec, isActionShot, payoffMaxSec, shotLengths, shotWindow, type ClipMeasure, type ShotPlan } from "./edl";

/** A clip measure: n frames at fps, SSIM falling linearly s0 -> s1, motion 1 % per step plus spikes {frame: value}. */
const clip = (o: { n?: number; fps?: number; s0?: number; s1?: number; spikes?: Record<number, number>; ssim?: (i: number) => number } = {}): ClipMeasure => {
  const n = o.n ?? 81, s0 = o.s0 ?? 0.98, s1 = o.s1 ?? 0.6;
  return {
    fps: o.fps ?? 16,
    ssim: Array.from({ length: n }, (_, i) => (o.ssim ? o.ssim(i) : s0 + ((s1 - s0) * i) / (n - 1))),
    motion: Array.from({ length: n }, (_, i) => (i === 0 ? 0 : o.spikes?.[i] ?? 1)),
  };
};
type In = ShotPlan & { measure: ClipMeasure };
const shot = (id: string, m: ClipMeasure, extra: Partial<ShotPlan> = {}): In => ({ id, plannedSec: 3.5, clipSec: m.ssim.length / m.fps, measure: m, ...extra });
const own = (edl: ReturnType<typeof buildEdl>, id: string) => edl.entries.find((e) => e.shotId === id && !e.kind)!;

describe("action shots", () => {
  it("a shot is action only with a planned contact or named hit words (never speed alone)", () => {
    expect(isActionShot({})).toBe(false);
    expect(isActionShot({ intensity: "brisk" })).toBe(false);
    expect(isActionShot({ intensity: "fast" })).toBe(false); // Shayan 2026-11-25: speed alone is never a hit
    expect(isActionShot({ contact: { what: "the fist meets the pad" } })).toBe(true);
  });
  it("the assembly reads contact / beat / intensity from the plan (intensity from the action words for older plans)", async () => {
    const { editFields } = await import("./processor");
    const contact = { what: "the fist meets the pad", hit: "punch" as const };
    expect(editFields({ intensity: "fast", beat: "impact", contact })).toEqual({ intensity: "fast", beat: "impact", contact });
    expect(editFields(undefined, "She sprints down the stairs and leaps onto the bus.")).toEqual({ intensity: "fast" }); // running + leaping: fast, but no hit
    expect(editFields(undefined, "He punches the attacker.")).toMatchObject({ contact: { hit: "punch" } });
    expect(editFields({ move: "static" }, "He walks to the kiosk.")).toEqual({ intensity: "brisk" });
  });
  it("a film without action shots gives the same EDL, byte for byte (calm / brisk / a beat alone change nothing)", () => {
    const base = [shot("a", clip({ spikes: { 70: 8 } })), shot("b", clip()), shot("c", clip(), { plannedSec: 5, payoff: true })];
    const marked = base.map((s, i) => ({ ...s, intensity: (i ? "brisk" : "calm") as ShotPlan["intensity"], ...(i === 1 ? { beat: "setup" as const } : {}) }));
    expect(JSON.stringify(buildEdl(marked))).toBe(JSON.stringify(buildEdl(base)));
    expect(buildEdl(base).contacts).toBeUndefined();
    expect(formatEdl(buildEdl(base))).not.toMatch(/contacts:/);
  });
});

describe("contact-aware windows (the Jackie Chan rule: let the hit land)", () => {
  // the hit lands late in the clip: frame 70 of 81 (4.375 s at 16 fps); the plain 3.5 s window (0-3.5 s) would cut it off
  const late = () => clip({ spikes: { 70: 8 } });
  const plan = { what: "the fist meets the pad", at: 0.85, hit: "punch" as const };

  it("the plain best window misses a late contact; the action window keeps it plus the hold", () => {
    expect(shotWindow(late(), 3.5).outSec).toBe(3.5);
    const edl = buildEdl([shot("a", late(), { contact: plan }), shot("b", clip(), { plannedSec: 5, payoff: true })]);
    const e = own(edl, "a");
    expect(e.contactSec).toBe(4.375);
    expect(e.inSec).toBeLessThanOrEqual(4.375);
    expect(e.outSec - e.contactSec!).toBeGreaterThanOrEqual(ACTION_TUNING.holdAfterContactFrames / FILM_FPS);
    expect(e.outSec - e.inSec).toBe(3.5); // the planned length is untouched (pacing floor)
    expect(e.reason).toMatch(/contact 4\.38 s kept \+ 3 frames after it; contact 4\.38 s \(flow, strength 1\.00\)/);
    expect(edl.contacts).toEqual([{ shotId: "a", filmSec: Math.round((4.375 - e.inSec) * 1e4) / 1e4, strength: 1, hit: "punch" }]);
    expect(formatEdl(edl)).toMatch(/contacts: a punch @ 3\.31 s, strength 1\.00/);
  });
  it("the window is the best-scoring one that keeps the contact (earliest that reaches the hold here: SSIM falls)", () => {
    const m = late();
    const L = contactLimits(m, 4.375);
    expect(L).toEqual({ frame: 70, minEnd: 73 }); // 3 film frames at 24 fps = 2 source frames at 16 fps
    const w = contactWindow(m, 3.5, 4.375).window!;
    expect(w.start).toBe(17);
    expect(contactLimits({ fps: 24, ssim: new Array(192).fill(1) }, 4).minEnd).toBe(96 + 1 + 3);
    expect(contactLimits(m, 4.375, 0.5).minEnd).toBe(72); // half speed: 1 source frame fills the 3-frame hold
  });
  it("a planned contact with no time: contact near the default point, measured from the motion peak", () => {
    const edl = buildEdl([shot("a", clip({ spikes: { 45: 6 } }), { intensity: "fast", contact: { what: "the punch lands" } }), shot("b", clip(), { plannedSec: 5, payoff: true })]);
    expect(own(edl, "a").contactSec).toBe(45 / 16);
    expect(edl.contacts![0]).toMatchObject({ shotId: "a", strength: 1 });
    expect(edl.contacts![0]!.hero).toBeUndefined();
  });
  it("no clear peak: the plan's point is used (source plan)", () => {
    const edl = buildEdl([shot("a", clip(), { contact: { what: "boots hit the roof", at: 0.5 } }), shot("b", clip(), { plannedSec: 5, payoff: true })]);
    expect(own(edl, "a").reason).toMatch(/contact 2\.53 s \(plan\)/);
    expect(own(edl, "a").contactSec).toBeCloseTo(81 / 16 / 2, 4);
  });
  it("a near-still clip (median motion ~0) never reads a tiny wobble as a hit: the noise floor gives source plan", () => {
    const still: ClipMeasure = { ...clip(), motion: Array.from({ length: 81 }, (_, i) => (i === 0 ? 0 : i === 50 ? 0.12 : 0.01)) };
    const edl = buildEdl([shot("a", still, { intensity: "fast", contact: { what: "the punch lands" } }), shot("b", clip(), { plannedSec: 5, payoff: true })]);
    expect(own(edl, "a").reason).toMatch(/contact 2\.78 s \(plan\)/);
    expect(CONTACT_MOTION_FLOOR).toBe(0.15);
  });
  it("the SSIM floor wins: a window that would keep the contact breaks the rules -> the best window, the contact is not recorded", () => {
    const m = clip({ spikes: { 70: 8 }, ssim: (i) => (i >= 60 ? 0.2 : 0.9) });
    const edl = buildEdl([shot("a", m, { contact: plan }), shot("b", clip(), { plannedSec: 5, payoff: true })]);
    const e = own(edl, "a");
    expect(e.contactSec).toBeUndefined();
    expect(e.reason).toMatch(/contact 4\.38 s not kept \(frame 60 SSIM 0\.2 < 0\.35\): kept the best window/);
    expect(e.reason).toMatch(/outside the window: not recorded/);
    expect(edl.contacts).toBeUndefined();
  });
  it("the payoff's contact is the hero hit unless the plan names one", () => {
    const edl = buildEdl([shot("a", clip({ spikes: { 45: 6 } }), { intensity: "fast", contact: { what: "the punch lands" } }), shot("b", clip({ spikes: { 40: 6 } }), { plannedSec: 5, payoff: true, contact: { what: "the door gives", hit: "body" } })]);
    expect(edl.contacts!.map((c) => [c.shotId, !!c.hero])).toEqual([["a", false], ["b", true]]);
    const planned = buildEdl([shot("a", clip({ spikes: { 45: 6 } }), { contact: { what: "x", hero: true } }), shot("b", clip({ spikes: { 40: 6 } }), { plannedSec: 5, payoff: true, intensity: "fast", contact: { what: "the punch lands" } })]);
    expect(planned.contacts!.map((c) => [c.shotId, !!c.hero])).toEqual([["a", true], ["b", false]]);
  });
  it("cut on action never ends before the contact + hold", () => {
    const m = clip({ s0: 0.9, s1: 0.9, spikes: { 50: 8, 40: 7 } }); // contact at frame 50; a later window end would be free
    const w = shotWindow(m, 3.5, { cutOnAction: true, contactSec: 50 / 16 });
    expect(w.outSec * 16).toBeGreaterThanOrEqual(53);
    expect(w.inSec).toBeLessThanOrEqual(50 / 16);
  });
  it("contacts follow the cuts: re-timed after an earlier entry changes length, dropped when outside the window", () => {
    const edl = buildEdl([shot("a", clip()), shot("b", clip({ spikes: { 45: 6 } }), { intensity: "fast", contact: { what: "the punch lands" } }), shot("c", clip(), { plannedSec: 5, payoff: true })]);
    const before = edl.contacts![0]!.filmSec;
    const moved = { ...edl, entries: edl.entries.map((e, i) => (i === 0 ? { ...e, outSec: e.outSec - 0.5 } : e)) };
    expect(filmContacts(moved, edl.contacts!)[0]!.filmSec).toBeCloseTo(before - 0.5, 4);
    expect(filmContacts(moved, edl.contacts!)[0]!.filmSec).toBeCloseTo(entryStarts(moved)[1]! / FILM_FPS + 45 / 16 - moved.entries[1]!.inSec, 4);
    const cut = { ...edl, entries: edl.entries.map((e) => (e.shotId === "b" ? { ...e, outSec: e.contactSec! - 0.1 } : e)) };
    expect(filmContacts(cut, edl.contacts!)).toEqual([]);
  });
});

describe("model-agnostic clip lengths (Wan 5 s at 16 fps, Veo 4 / 6 / 8 s at 24 fps)", () => {
  it("Wan's 81 frames at 16 fps keep the old values: a 1 s handle, a 5 s payoff", () => {
    expect(handleSec(81 / 16)).toBe(1);
    expect(payoffMaxSec(81 / 16)).toBe(5);
    expect(payoffMaxSec(121 / 24)).toBe(5); // a 24 fps 5 s clip
  });
  it("a 4 s clip: a 0.8 s handle; a 4 s plan is trimmed only to the pacing floor; the payoff uses its whole clip", () => {
    expect(handleSec(4)).toBeCloseTo(0.8, 9);
    const L = shotLengths([{ id: "a", plannedSec: 4, clipSec: 4 }, { id: "b", plannedSec: 3, clipSec: 4 }, { id: "c", plannedSec: 4, clipSec: 4, payoff: true }]);
    expect(L.frames).toEqual([84, 72, 96]); // 3.5 s (pacing floor), 3 s, the payoff's whole 4 s clip (no hold: its plan fits the clip)
    expect(L.shortSec).toBe(0.5); // the 4 s clips cannot reach the 11 s plan: said, never stretched
    const m = clip({ n: 96, fps: 24, spikes: { 80: 8 } });
    const edl = buildEdl([shot("a", m, { plannedSec: 3, clipSec: 4, contact: { what: "kick", at: 0.85 } }), shot("b", clip({ n: 96, fps: 24 }), { plannedSec: 3, clipSec: 4, payoff: true })]);
    const e = own(edl, "a");
    expect(e.contactSec).toBeCloseTo(80 / 24, 4);
    expect(e.outSec - e.contactSec!).toBeGreaterThanOrEqual(3 / 24 - 1e-9);
  });
  it("an 8 s clip: the payoff may use all 8 s (Wan's 5 s cap no longer cuts a Veo 8 s hero short)", () => {
    expect(handleSec(8)).toBe(1);
    expect(payoffMaxSec(8)).toBe(8);
    const L = shotLengths([{ id: "a", plannedSec: 6, clipSec: 8 }, { id: "b", plannedSec: 8, clipSec: 8, payoff: true }]);
    expect(L.frames).toEqual([144, 192]);
    expect(L.shortSec).toBe(0);
    const edl = buildEdl([shot("a", clip({ n: 192, fps: 24 }), { plannedSec: 6, clipSec: 8 }), shot("b", clip({ n: 192, fps: 24, spikes: { 170: 9 } }), { plannedSec: 8, clipSec: 8, payoff: true, contact: { what: "the car hits the wall", at: 0.9, hit: "crash" } })]);
    expect(edl.filmSec).toBe(14);
    expect(own(edl, "b").outSec).toBe(8);
    expect(edl.contacts).toEqual([{ shotId: "b", filmSec: 6 + 170 / 24, strength: 1, hit: "crash", hero: true }].map((c) => ({ ...c, filmSec: Math.round(c.filmSec * 1e4) / 1e4 })));
  });
});
