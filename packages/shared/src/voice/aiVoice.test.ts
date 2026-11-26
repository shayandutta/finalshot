import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ShotListSchema, normalizePlan, type ShotList } from "../shotList";
import type { FilmInputs } from "../inputs/filmInputs";
import { aiLineLipSynced, aiVoiceFor, aiVoiceRendered, aiVoiceShots, aiVoiceTimeline, AI_LINE_GAP_SEC, AI_LINE_LEAD_SEC, onScreenSpeaker, aiVoiceUnavailable, aiVoiceUsd, DEFAULT_ELEVENLABS_VOICES, linesInScript, pickedAiVoice, spokenLines, stockVoicesFrom, sttUsd, ttsUsd, voicesFor, wantsAiVoice } from "./aiVoice";
import { assignLines, checkDialogue, linesFromWords, shotSpans } from "./dialogue";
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
  it("every speaker of a shot is voiced, in the written order (Leftovers L2); a shot without a person speaks nothing", () => {
    const { lines, skipped } = spokenLines(two());
    expect(lines).toEqual([
      { shotId: "sh1", speakerId: "c1", text: "Okay, watch this." },
      { shotId: "sh2", speakerId: "c2", text: "No way." },
      { shotId: "sh2", speakerId: "c1", text: "Told you." },
      { shotId: "sh3", speakerId: "c1", text: "Come on!" },
    ]);
    expect(skipped.join(" | ")).not.toMatch(/second speaker/);
    expect(skipped.join(" | ")).toMatch(/sh5: "Open 24h" has nobody/);
    // consecutive words of the same speaker stay one line
    const l = two();
    l.shots[1]!.scriptText = ['MIRA: "No way."', 'MIRA: "Really?"', 'ARUN: "Told you."'].join(String.fromCharCode(10));
    expect(spokenLines(l).lines.filter((x) => x.shotId === "sh2")).toEqual([{ shotId: "sh2", speakerId: "c2", text: "No way. Really?" }, { shotId: "sh2", speakerId: "c1", text: "Told you." }]);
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
    expect(aiVoiceFor(two(), m5())!.lines).toHaveLength(4);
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
    expect(aiVoiceUsd(v)).toBeCloseTo((17 + 7 + 9 + 8) * 0.00008, 6);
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

describe("Leftovers L2: the AI lines as one continuous voice track (timeline, pure)", () => {
  it("the on-screen speaker is lip-synced, the other speaker of the shot is voice-over; a wide is voice-over", () => {
    const l = two();
    const { lines } = spokenLines(l);
    expect(onScreenSpeaker(l.shots[1]!, lines)).toBe("c2");
    expect(lines.map((x) => aiLineLipSynced(l, x, lines))).toEqual([true, true, false, false]);
    // an off-screen speaker (not in the shot) never takes the mouth
    expect(onScreenSpeaker({ id: "sh1", characterIds: ["c2"] }, [{ shotId: "sh1", speakerId: "c1", text: "x" }])).toBeUndefined();
  });
  it("lines placed in written order on the shot spans, never overlapping; shots grow to hold them; dialogue passes the checks", () => {
    const l = two();
    [4, 2, 5, 4, 2, 5].forEach((d, i) => { l.shots[i]!.durationSec = d; });
    const { lines } = spokenLines(l);
    const secs = [1.5, 1.2, 1.4, 0.9];
    const t = aiVoiceTimeline(l, lines, secs);
    // sh2 holds 0.2 + 1.2 + 0.25 + 1.4 + 0.3 tail = 3.35 -> 4 s
    expect(t.plan.shots[1]!.durationSec).toBe(4);
    expect(t.plan.shots[0]!.durationSec).toBe(4);
    const spans = shotSpans(t.plan);
    expect(t.placed[0]).toMatchObject({ shotId: "sh1", startSec: AI_LINE_LEAD_SEC, endSec: 1.7, voiceOver: false });
    expect(t.placed[1]).toMatchObject({ shotId: "sh2", speakerId: "c2", startSec: spans[1]!.startSec + AI_LINE_LEAD_SEC, voiceOver: false });
    expect(t.placed[2]!.startSec).toBeCloseTo(t.placed[1]!.endSec + AI_LINE_GAP_SEC, 3);
    expect(t.placed[2]).toMatchObject({ speakerId: "c1", voiceOver: true });
    expect(t.placed[3]).toMatchObject({ shotId: "sh3", startSec: spans[2]!.startSec + AI_LINE_LEAD_SEC, voiceOver: true });
    expect(t.dialogue.map((d) => [d.shotId, d.speaker, !!d.voiceOver])).toEqual([["sh1", "c1", false], ["sh2", "c2", false], ["sh2", "c1", true], ["sh3", "c1", true]]);
    for (const [i, d] of t.dialogue.entries()) if (i) expect(d.startSec).toBeGreaterThanOrEqual(t.dialogue[i - 1]!.endSec);
    expect(checkDialogue({ ...t.plan, dialogue: t.dialogue })).toEqual([]);
    expect(() => aiVoiceTimeline(l, lines, [1])).toThrow(/one spoken length per line/);
  });
  it("a short on-screen cutSec is dropped on a speaking shot (the line needs the time)", () => {
    const l = two();
    l.shots[0]!.spec = { ...l.shots[0]!.spec!, cutSec: 1 } as typeof l.shots[0]["spec"];
    const t = aiVoiceTimeline(l, [{ shotId: "sh1", speakerId: "c1", text: "Okay" }], [2]);
    expect(t.plan.shots[0]!.spec?.cutSec).toBeUndefined();
  });
  it("aiVoiceRendered: true only when the tts track and the dialogue match today's lines and places", () => {
    const l = two();
    const v = aiVoiceFor(l, m5())!;
    const t = aiVoiceTimeline(l, v.lines, v.lines.map(() => 1));
    const done = { ...t.plan, aiVoice: v, dialogue: t.dialogue, voiceTrack: { assetId: "trk", source: "tts" as const, offsetSec: 0 } };
    expect(aiVoiceRendered(done)).toBe(true);
    expect(aiVoiceRendered({ ...done, voiceTrack: { ...done.voiceTrack, source: "audio" } })).toBe(false);
    expect(aiVoiceRendered({ ...done, aiVoice: { ...v, lines: v.lines.map((x, i) => (i ? x : { ...x, text: "Changed." })) } })).toBe(false);
    // a shot made longer after the render moves every later line: rendered again
    expect(aiVoiceRendered({ ...done, shots: done.shots.map((s, i) => (i ? s : { ...s, durationSec: s.durationSec + 2 })) })).toBe(false);
  });
});
