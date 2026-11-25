/** Commercial edit grammar (grammar.ts): pure EDL tests on synthetic measures ($0, no ffmpeg). */
import { describe, expect, it } from "vitest";
import { ACTION_TUNING } from "@frameloop/shared";
import { buildEdl, entryFrames, entryStarts, FILM_FPS, formatEdl, type ClipMeasure, type Edl, type ShotPlan } from "./edl";
import { ASL_PROFILES, aslLengths, cutGrammar, editProfileOf, GRAMMAR, grammarLengths, normInv, payoffHold, roleOf, type GrammarLine, type GrammarShot } from "./grammar";

/** A Wan-like clip measure: 81 frames at 16 fps (5.06 s), SSIM falling 0.98 -> 0.6, motion 1 % per step plus spikes. */
const clip = (spikes: Record<number, number> = {}): ClipMeasure => ({
  fps: 16,
  ssim: Array.from({ length: 81 }, (_, i) => 0.98 + ((0.6 - 0.98) * i) / 80),
  motion: Array.from({ length: 81 }, (_, i) => (i === 0 ? 0 : spikes[i] ?? 1)),
});
type In = ShotPlan & { measure: ClipMeasure };
const shot = (id: string, extra: Partial<In> = {}): In => { const m = extra.measure ?? clip(); return { id, plannedSec: 3.5, clipSec: m.ssim.length / m.fps, measure: m, ...extra }; };
const three = (extra: Partial<Record<"a" | "b" | "c", Partial<In>>> = {}) => [shot("a", extra.a), shot("b", extra.b), shot("c", { plannedSec: 4, payoff: true, ...extra.c })];
const gs = (shots: In[]): GrammarShot[] => shots.map((s) => ({ id: s.id, plannedSec: s.plannedSec, clipSec: s.clipSec, ...(s.cutSec !== undefined ? { cutSec: s.cutSec } : {}), ...(s.role ? { role: s.role } : {}) }));
const own = (edl: Edl, id: string) => edl.entries.find((e) => e.shotId === id && !e.kind)!;
const cutInto = (edl: Edl, id: string) => entryStarts(edl)[edl.entries.findIndex((e) => e.shotId === id && !e.kind)]! / FILM_FPS;

describe("grammar: invariants", () => {
  it("a film with no roles, no dialogue and no profile: the same shots and the same EDL object back", () => {
    const shots = three();
    expect(grammarLengths(shots).shots).toBe(shots);
    const edl = buildEdl(shots);
    const before = JSON.stringify(edl);
    expect(cutGrammar(edl, gs(shots), [])).toBe(edl);
    expect(JSON.stringify(edl)).toBe(before);
    expect(edl.grammar).toBeUndefined();
  });
  it("roles and the profile are read defensively from the plan (no schema field)", () => {
    expect(roleOf({ spec: { beat: "reaction" } })).toBe("reaction");
    expect(roleOf({ role: "insert" })).toBe("insert");
    expect(roleOf({ spec: { beat: "impact" } })).toBeUndefined();
    expect(roleOf(null)).toBeUndefined();
    expect(editProfileOf({})).toBeUndefined();
    expect(editProfileOf({ EDIT_PROFILE: "commercial" })).toBe("commercial");
    expect(editProfileOf({}, { editProfile: "commercial" })).toBe("commercial");
    expect(editProfileOf({}, { editProfile: "anything" })).toBeUndefined();
  });
});

describe("grammar: inserts and the ASL profile", () => {
  it("an insert is 0.6-1.5 s on screen, whatever its planned length", () => {
    const { shots, changes } = grammarLengths(three({ b: { role: "insert" } }));
    expect(shots[1]!.cutSec).toBe(1.5);
    expect(changes).toEqual([{ shotId: "b", cutSec: 1.5, why: "insert: 0.6-1.5 s" }]);
    expect(grammarLengths([shot("a", { role: "insert", plannedSec: 0.3 }), shot("z", { payoff: true })]).shots[0]!.cutSec).toBe(15 / 24); // 0.625 s: the first whole frame >= 0.6 s
    const edl = buildEdl(shots);
    expect(entryFrames(edl).frames[1]).toBe(36); // 1.5 s
  });
  it("commercial ASL: log-normal skew, mean ~2.5-3 s, longest where the plan was longest, the payoff untouched", () => {
    const planned = [4, 3, 4, 2, 3.5, 3, 2.5, 5];
    const shots = [...planned.map((p, i) => shot(`s${i}`, { plannedSec: p })), shot("hero", { plannedSec: 5, payoff: true })];
    const { shots: out } = grammarLengths(shots, "commercial");
    const l = out.slice(0, -1).map((s) => s.cutSec!);
    const mean = l.reduce((a, b) => a + b, 0) / l.length;
    const sorted = [...l].sort((a, b) => a - b);
    const median = (sorted[3]! + sorted[4]!) / 2;
    expect(mean).toBeGreaterThanOrEqual(2.5);
    expect(mean).toBeLessThanOrEqual(3);
    expect(median).toBeLessThan(mean); // right-skewed
    expect(Math.min(...l)).toBeGreaterThanOrEqual(ASL_PROFILES.commercial.minSec);
    expect(Math.max(...l)).toBeLessThanOrEqual(ASL_PROFILES.commercial.maxSec);
    expect(l[7]).toBe(Math.max(...l)); // planned 5 s -> the longest
    expect(l[3]).toBe(Math.min(...l)); // planned 2 s -> the shortest
    expect(out.at(-1)!.cutSec).toBeUndefined();
    expect(l.every((x) => Number.isInteger(Math.round(x * FILM_FPS * 1e6) / 1e6))).toBe(true); // whole frames
    expect(grammarLengths(shots, "commercial").shots.map((s) => s.cutSec)).toEqual(out.map((s) => s.cutSec)); // deterministic
  });
  it("normInv is the standard normal quantile", () => {
    expect(normInv(0.5)).toBeCloseTo(0, 9);
    expect(normInv(0.975)).toBeCloseTo(1.959964, 5);
    expect(normInv(0.01)).toBeCloseTo(-2.326348, 5);
    expect(aslLengths([], "commercial")).toEqual([]);
  });
});

describe("grammar: J and L cuts on the voice lane", () => {
  it("J-cut: into a speaker change the voice leads the picture by 4-8 frames (a roll: the film length holds)", () => {
    const shots = three();
    const edl = buildEdl(shots);
    expect(cutInto(edl, "b")).toBe(3.5);
    const lines: GrammarLine[] = [{ shotId: "a", startSec: 0.5, endSec: 3.0 }, { shotId: "b", startSec: 3.4, endSec: 5.0 }];
    const g = cutGrammar(edl, gs(shots), lines);
    const lead = (cutInto(g, "b") - 3.4) * FILM_FPS;
    expect(lead).toBeGreaterThanOrEqual(4);
    expect(lead).toBeLessThanOrEqual(8);
    expect(own(g, "b").inSec).toBeCloseTo(4 / 24, 4); // the incoming shot starts 4 frames into its clip: same sync
    expect(g.filmSec).toBe(edl.filmSec);
    expect(g.grammar!.rolls).toEqual([expect.objectContaining({ from: "a", to: "b", kind: "j_cut", frames: 4 })]);
    expect(formatEdl(g)).toMatch(/grammar: a\|b j_cut \+4 f/);
  });
  it("no speaker change (the same speaker carries on): no J-cut", () => {
    const shots = three();
    const lines: GrammarLine[] = [{ shotId: "a", startSec: 0.5, endSec: 3.0, speaker: "ana" }, { shotId: "b", startSec: 3.4, endSec: 5.0, speaker: "ana" }];
    expect(cutGrammar(buildEdl(shots), gs(shots), lines).grammar).toBeUndefined();
  });
  it("L-cut: a line ends near the cut and nobody new starts: the picture leaves early, the voice trails over the next shot", () => {
    const shots = three();
    const edl = buildEdl(shots);
    const g = cutGrammar(edl, gs(shots), [{ shotId: "a", startSec: 0.5, endSec: 3.6 }]);
    const trail = (3.6 - cutInto(g, "b")) * FILM_FPS;
    expect(trail).toBeGreaterThanOrEqual(4);
    expect(trail).toBeLessThanOrEqual(8);
    // b's clip starts on its first frame (no head room): a slip, b runs 4 frames longer at its tail; the film holds
    expect(g.grammar!.rolls![0]).toMatchObject({ kind: "l_cut", frames: -4, slip: true });
    expect(own(g, "b").inSec).toBe(0);
    expect(g.filmSec).toBe(edl.filmSec);
  });
  it("L-cut into a shot with its own line: never slipped against the voice (no head room = no move)", () => {
    const shots = three();
    const g = cutGrammar(buildEdl(shots), gs(shots), [{ shotId: "a", startSec: 0.5, endSec: 3.6 }, { shotId: "b", startSec: 5.0, endSec: 6.0 }]);
    expect(g.grammar!.rolls![0]).toMatchObject({ kind: "l_cut", frames: 0 });
    expect(cutInto(g, "b")).toBe(3.5);
  });
});

describe("grammar: reaction shots and the payoff hold", () => {
  it("a reaction cuts in 3 frames after the line it reacts to", () => {
    const shots = three({ b: { role: "reaction" } });
    const g = cutGrammar(buildEdl(shots), gs(shots), [{ shotId: "a", startSec: 0.5, endSec: 3.2 }]);
    expect((cutInto(g, "b") - 3.2) * FILM_FPS).toBeCloseTo(GRAMMAR.reactionAfterLineFrames + 0.2, 4); // whole frames: 3.33 s
    expect(g.grammar!.rolls![0]).toMatchObject({ kind: "reaction", frames: -4 });
  });
  it("a reaction to an action cuts in right after the contact's hold, never below the pacing floor", () => {
    const shots = three({ a: { measure: clip({ 45: 6 }), intensity: "fast", contact: { what: "the punch lands" } }, b: { role: "reaction" } });
    const edl = buildEdl(shots);
    expect(own(edl, "a").contactSec).toBe(45 / 16);
    const g = cutGrammar(edl, gs(shots));
    // wanted: contact 2.81 s + 3 frames = 2.94 s (-13 frames); the floor (3.5 - 0.5 s) stops it at 3.0 s
    expect(cutInto(g, "b")).toBe(3);
    expect(g.grammar!.rolls![0]).toMatchObject({ kind: "reaction", frames: -12 });
    expect(cutInto(g, "b")).toBeGreaterThanOrEqual(45 / 16 + ACTION_TUNING.holdAfterContactFrames / FILM_FPS);
    expect(g.contacts).toEqual(edl.contacts);
  });
  it("payoff hold: the shot before the payoff runs a beat longer, the payoff keeps its length, the film grows by it", () => {
    const shots = three();
    const edl = buildEdl(shots);
    const g = payoffHold(edl, gs(shots));
    const add = Math.round(GRAMMAR.payoffHoldSec * FILM_FPS);
    expect(entryFrames(g).frames[1]).toBe(entryFrames(edl).frames[1]! + add);
    expect(entryFrames(g).frames[2]).toBe(entryFrames(edl).frames[2]);
    expect(g.filmSec).toBeCloseTo(edl.filmSec! + add / FILM_FPS, 6);
    expect(g.plannedSec).toBeCloseTo(edl.plannedSec! + add / FILM_FPS, 4);
    expect(g.grammar!.payoffHoldSec).toBeCloseTo(add / FILM_FPS, 4);
  });
});

describe("roleOf reads the planner's coverage role", () => {
  it("spec.coverage reaction / insert become edit roles; master / medium / close do not", async () => {
    const { roleOf } = await import("./grammar");
    expect(roleOf({ spec: { coverage: "reaction" } })).toBe("reaction");
    expect(roleOf({ spec: { coverage: "insert" } })).toBe("insert");
    expect(roleOf({ spec: { coverage: "master" } })).toBeUndefined();
  });
});
