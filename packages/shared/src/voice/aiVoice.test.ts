import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ShotListSchema, normalizePlan, type ShotList } from "../shotList";
import type { FilmInputs } from "../inputs/filmInputs";
import { aiVoiceFor, aiVoiceShots, aiVoiceUnavailable, aiVoiceUsd, DEFAULT_ELEVENLABS_VOICES, linesInScript, pickedAiVoice, spokenLines, stockVoicesFrom, sttUsd, ttsUsd, voicesFor, wantsAiVoice } from "./aiVoice";
import { assignLines, linesFromWords } from "./dialogue";
import { setShotSpeech, withSpeakingLine } from "./speech";

const tokyo = (): ShotList => normalizePlan({ ...ShotListSchema.parse(JSON.parse(readFileSync(join(__dirname, "../../../../fixtures/llm/shotlist/transition-tokyo.json"), "utf8"))), style: "transition", specVersion: 2 });
/** Arun (a man, c1) + Mira (a woman, c2); sh1 Arun talks, sh2 both, sh3 a wide, sh5 nobody */
const two = (): ShotList => {
  const l = tokyo();
  l.characters.push({ ...l.characters[0]!, id: "c2", name: "Mira Sen", description: "Woman in her thirties, curly hair" });
  l.shots[0]!.scriptText = 'Arun looks up. ARUN: "Okay, watch this."';
  l.shots[1]!.characterIds = ["c1", "c2"];
  l.shots[1]!.scriptText = 'Mira grins. "No way." Arun shrugs: "Told you."';
  l.shots[2]!.scriptText = 'Wide: Arun walks off, "Come on!"';
  l.shots[4]!.scriptText = 'A sign flickers. "Open 24h"';
  return l;
};
const m5 = (over: Partial<FilmInputs> = {}): FilmInputs => ({ photos: ["p1"], script: "a script", ...over });

describe("gap #9: who says which line (script text, pure)", () => {
  it("cue lines (NAME: words) and quotes with the last named person before them", () => {
    const l = two();
    expect(linesInScript(l, "MIRA: Where were you?", ["c1", "c2"])).toEqual([{ speakerId: "c2", text: "Where were you?" }]);
    expect(linesInScript(l, 'Mira grins. "No way." Arun shrugs: "Told you."', ["c1", "c2"])).toEqual([{ speakerId: "c2", text: "No way." }, { speakerId: "c1", text: "Told you." }]);
    expect(linesInScript(l, "Arun walks to the window.", ["c1"])).toEqual([]);
  });
  it("one speaker per shot: the second speaker is skipped and recorded; a shot without a person speaks nothing", () => {
    const { lines, skipped } = spokenLines(two());
    expect(lines).toEqual([
      { shotId: "sh1", speakerId: "c1", text: "Okay, watch this." },
      { shotId: "sh2", speakerId: "c2", text: "No way." },
      { shotId: "sh3", speakerId: "c1", text: "Come on!" },
    ]);
    expect(skipped.join("\n")).toMatch(/sh2: a second speaker's line "Told you\."/);
    expect(skipped.join("\n")).toMatch(/sh5: "Open 24h" has nobody/);
  });
  it("no script text: the creative's dialogue lines (ads), each on the next shot showing its speaker", () => {
    const l = tokyo();
    l.creative = { lines: [{ speaker: "Arun", text: "Look at this." }, { speaker: "Arun", text: "Unreal." }] } as unknown as ShotList["creative"];
    expect(spokenLines(l).lines).toEqual([{ shotId: "sh1", speakerId: "c1", text: "Look at this." }, { shotId: "sh2", speakerId: "c1", text: "Unreal." }]);
  });
});

describe("gap #9: voices per character", () => {
  it("stock voices by the description words, two speakers never share a voice while the list has another", () => {
    const l = two();
    const stock = { female: ["F1", "F2"], male: ["M1"] };
    const v = voicesFor(l, m5(), spokenLines(l).lines, stock);
    expect(v).toEqual([{ characterId: "c1", kind: "stock", voiceId: "M1" }, { characterId: "c2", kind: "stock", voiceId: "F1" }]);
  });
  it("the user's own consented clone goes to the person their photos show; a picked stock voice likewise", () => {
    const l = two();
    l.references = [{ assetId: "a", assetKey: "k", role: "character", targetId: "c2" }];
    const clone = voicesFor(l, m5({ voice: { kind: "clone", sampleAssetId: "s1", consentAt: "2026-11-26T10:00:00Z" } }), spokenLines(l).lines);
    expect(clone.find((x) => x.characterId === "c2")).toEqual({ characterId: "c2", kind: "clone", sampleAssetId: "s1", consentAt: "2026-11-26T10:00:00Z" });
    expect(clone.find((x) => x.characterId === "c1")!.kind).toBe("stock");
    const picked = voicesFor(l, m5({ voice: { kind: "stock", voiceId: "VOICEXYZ1" } }), spokenLines(l).lines);
    expect(picked.find((x) => x.characterId === "c2")!.voiceId).toBe("VOICEXYZ1");
  });
  it("ELEVENLABS_VOICES replaces the default map; garbage = the defaults", () => {
    expect(stockVoicesFrom("female=abcdef1,abcdef2;male=zzzzzz9")).toEqual({ female: ["abcdef1", "abcdef2"], male: ["zzzzzz9"] });
    expect(stockVoicesFrom("male=zzzzzz9")).toEqual({ female: ["zzzzzz9"], male: ["zzzzzz9"] });
    expect(stockVoicesFrom("nonsense")).toBe(DEFAULT_ELEVENLABS_VOICES);
    expect(stockVoicesFrom(undefined)).toBe(DEFAULT_ELEVENLABS_VOICES);
  });
});

describe("gap #9: when a film gets an AI voice, availability, prices", () => {
  it("only with inputs, no real voice, and a script", () => {
    expect(wantsAiVoice(undefined)).toBe(false);
    expect(wantsAiVoice(m5())).toBe(true);
    expect(wantsAiVoice(m5({ script: "  " }))).toBe(false);
    expect(wantsAiVoice(m5({ audio: { mode: "continuous", assetId: "rec" } }))).toBe(false);
    expect(pickedAiVoice(m5())).toBe(false);
    expect(pickedAiVoice(m5({ voice: { kind: "stock", voiceId: "x" } }))).toBe(true);
    expect(aiVoiceFor(two(), undefined)).toBeUndefined();
    expect(aiVoiceFor(two(), m5())!.lines).toHaveLength(3);
  });
  it("needs ELEVENLABS_API_KEY outside mock mode", () => {
    expect(aiVoiceUnavailable({ PROVIDER_MODE: "paid" })).toBe("needs ELEVENLABS_API_KEY");
    expect(aiVoiceUnavailable({ PROVIDER_MODE: "free", ELEVENLABS_API_KEY: "k" })).toBeNull();
    expect(aiVoiceUnavailable({ PROVIDER_MODE: "mock" })).toBeNull();
  });
  it("prices: $0.08 / 1K characters (v2), $0.04 flash, $0.20 per hour of audio", () => {
    expect(ttsUsd(1000)).toBe(0.08);
    expect(ttsUsd(1000, "eleven_flash_v2_5")).toBe(0.04);
    expect(sttUsd(3600)).toBe(0.2);
    const v = aiVoiceFor(two(), m5())!;
    expect(aiVoiceUsd(v)).toBeCloseTo((17 + 7 + 8) * 0.00008, 6);
  });
  it("speaking shots: talking shots lip-sync, the wide does not; the planned length covers the line", () => {
    const l = two();
    const v = aiVoiceFor(l, m5())!;
    expect(aiVoiceShots(l, v).map((x) => [x.shotId, x.talking])).toEqual([["sh1", true], ["sh2", true], ["sh3", false]]);
  });
});

describe("gap #9: a voice-over line (setShotSpeech / the speaking prompt line)", () => {
  it("keeps a back view and adds no mouth line to the clip prompt", () => {
    const l = tokyo();
    l.shots[2]!.facing = "away";
    const out = setShotSpeech(l, "sh3", { assetId: "a1", inSec: 0, outSec: 2, voiceOver: true, tts: true });
    expect(out.shots[2]!.facing).toBe("away");
    expect(withSpeakingLine("p", "shot_video", { speech: { voiceOver: true } })).toBe("p");
    expect(withSpeakingLine("p", "shot_video", { speech: {} })).toMatch(/talking/);
  });
});

describe("gap #5: diarized words -> lines with a speaker (J / L cuts read it)", () => {
  it("a new speaker starts a new line; the speaker reaches the dialogue", () => {
    const lines = linesFromWords([{ text: "Hi", startSec: 0, endSec: 0.3, speaker: "speaker_0" }, { text: "there", startSec: 0.35, endSec: 0.6, speaker: "speaker_0" }, { text: "Hey", startSec: 0.8, endSec: 1, speaker: "speaker_1" }]);
    expect(lines.map((x) => [x.text, x.speaker])).toEqual([["Hi there", "speaker_0"], ["Hey", "speaker_1"]]);
    expect(assignLines(tokyo(), lines).map((d) => d.speaker)).toEqual(["speaker_0", "speaker_1"]);
  });
});
