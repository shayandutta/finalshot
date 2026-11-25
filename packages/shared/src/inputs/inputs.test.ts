import { describe, expect, it } from "vitest";
import { checkInputs, DEFAULT_STOCK_VOICE, FilmInputsSchema, inputMode, MAX_CLIP_SEC, perShotDurations, resolveVoiceSource, type FilmInputs } from "./filmInputs";
import { cutPoints, midWord, pickSegments, sceneCutsFromShots, type Measured } from "./segments";

const i = (o: Partial<FilmInputs>): FilmInputs => FilmInputsSchema.parse({ photos: ["p1"], ...o });

describe("input modes M1-M5 (§4h)", () => {
  it.each([
    [{ video: { assetId: "v", use: "full" } }, "M1"],
    [{ video: { assetId: "v", use: "initial" } }, "M2"],
    [{ video: { assetId: "v", use: "reference" } }, "M2"],
    [{ audio: { mode: "per_shot", clips: [{ assetId: "a1", durationSec: 3 }] } }, "M3"],
    [{ audio: { mode: "continuous", assetId: "a" }, script: "hi" }, "M4"],
    [{ script: "hello there" }, "M5"],
  ] as const)("%j -> %s", (o, m) => expect(inputMode(i(o as Partial<FilmInputs>))).toBe(m));
});

describe("one voice source per film: video > audio > clone > stock", () => {
  it("real video audio wins; a reference-only video gives its voice only when allowed", () => {
    expect(resolveVoiceSource(i({ video: { assetId: "v", use: "initial" }, audio: { mode: "continuous", assetId: "a" } }))).toEqual({ kind: "video", assetId: "v" });
    expect(resolveVoiceSource(i({ video: { assetId: "v", use: "reference" }, audio: { mode: "continuous", assetId: "a" } }))).toEqual({ kind: "audio", assetId: "a" });
    expect(resolveVoiceSource(i({ video: { assetId: "v", use: "reference" }, useReferenceVoice: true }))).toEqual({ kind: "video", assetId: "v" });
    expect(resolveVoiceSource(i({ video: { assetId: "v", use: "initial", hasSpeech: false }, script: "x" }))).toEqual({ kind: "stock", voiceId: DEFAULT_STOCK_VOICE });
  });
  it("per-shot recordings, then a consented clone, then a stock voice", () => {
    expect(resolveVoiceSource(i({ audio: { mode: "per_shot", clips: [{ assetId: "a1", durationSec: 2 }, { assetId: "a2", durationSec: 3 }] } }))).toEqual({ kind: "per_shot", assetIds: ["a1", "a2"] });
    expect(resolveVoiceSource(i({ script: "x", voice: { kind: "clone", sampleAssetId: "s", consentAt: "2026-11-25" } }))).toEqual({ kind: "clone", sampleAssetId: "s" });
    expect(resolveVoiceSource(i({ script: "x", voice: { kind: "stock", voiceId: "v7" } }))).toEqual({ kind: "stock", voiceId: "v7" });
  });
});

describe("checkInputs: plain questions, never jargon", () => {
  it("clear combinations pass", () => {
    expect(checkInputs(i({ video: { assetId: "v", use: "full", durationSec: 20 } }))).toEqual([]);
    expect(checkInputs(i({ script: "I talk, then I'm in Tokyo." }))).toEqual([]);
    expect(checkInputs(i({ audio: { mode: "continuous", assetId: "a" } }))).toEqual([]);
  });
  it("a video with a voice + separate audio for every shot: which voice?", () => {
    expect(checkInputs(i({ video: { assetId: "v", use: "full", durationSec: 20 }, audio: { mode: "per_shot", clips: [{ assetId: "a", durationSec: 2 }] } }))[0]).toMatch(/which voice should the film use\?/);
    expect(checkInputs(i({ video: { assetId: "v", use: "full", durationSec: 20 }, audio: { mode: "per_shot", clips: [{ assetId: "a", durationSec: 2 }] }, allowMixedVoice: true }))).toEqual([]);
  });
  it("no face, no words, a very short full video, recording + AI voice", () => {
    expect(checkInputs(FilmInputsSchema.parse({ script: "x" }))[0]).toMatch(/Who's in it\?/);
    expect(checkInputs(i({}))[0]).toMatch(/What happens, and what do you say\?/);
    expect(checkInputs(i({ video: { assetId: "v", use: "full", durationSec: 4 } })).join(" ")).toMatch(/very short/);
    expect(checkInputs(i({ audio: { mode: "continuous", assetId: "a" }, voice: { kind: "stock", voiceId: "v" } })).join(" ")).toMatch(/use your recording, or mix both\?/);
  });
  it("no jargon in any question", () => {
    const all = checkInputs(FilmInputsSchema.parse({ video: { assetId: "v", use: "full", durationSec: 3 }, audio: { mode: "continuous", assetId: "a" }, voice: { kind: "stock", voiceId: "v" } }));
    for (const q of all) expect(q).not.toMatch(/\bM[1-5]\b|STT|TTS|lip.?sync/i);
  });
});

describe("per-shot recordings set the shots (M3)", () => {
  it("each shot = its recording + up to 0.4 s, rounded up; longer than the longest clip = two angles", () => {
    expect(perShotDurations([{ durationSec: 2.3 }, { durationSec: 4.9 }])).toEqual([{ clip: 0, part: 1, durationSec: 3 }, { clip: 1, part: 1, durationSec: 6 }]);
    const long = perShotDurations([{ durationSec: 11 }]);
    expect(long.map((x) => x.part)).toEqual([1, 2]);
    expect(long.reduce((a, b) => a + b.durationSec, 0)).toBeGreaterThanOrEqual(11.4);
    expect(long.every((x) => x.durationSec <= MAX_CLIP_SEC)).toBe(true);
  });
});

describe("segmentPicker: the real opening and ending, never mid-word", () => {
  const m: Measured = { durationSec: 20, sceneCuts: [4.1, 15.8], silences: [{ startSec: 3.6, endSec: 4.4 }, { startSec: 9.0, endSec: 9.6 }, { startSec: 16.0, endSec: 16.5 }] };
  it("cut points: scene cuts and the middle of pauses", () => {
    expect(cutPoints(m).map((p) => p.kind)).toEqual(["pause", "scene", "pause", "scene", "pause"]);
    expect(midWord(m, 6)).toBe(true);
    expect(midWord(m, 9.3)).toBe(false);
  });
  it("the opening ends on the cut point nearest the target; the closing starts near the end", () => {
    const s = pickSegments(m, { openingSec: 4, closingSec: 4 });
    expect(s.opening!.outSec).toBeCloseTo(4, 0);
    expect(s.closing!.inSec).toBeGreaterThan(15);
    expect(s.closing!.outSec).toBe(20);
  });
  it("never a segment under 1.5 s; a silent video with no cuts is cut at the target", () => {
    expect(pickSegments({ durationSec: 1, sceneCuts: [], silences: [] }, { openingSec: 3 }).opening).toBeUndefined();
    expect(pickSegments({ durationSec: 10, sceneCuts: [], silences: [] }, { openingSec: 3 }).opening).toMatchObject({ inSec: 0, outSec: 3 });
  });
  it("scene cuts from an analysis's shot lengths", () => expect(sceneCutsFromShots([{ durationSec: 2 }, { durationSec: 3.5 }, { durationSec: 1 }])).toEqual([2, 5.5]));
});
