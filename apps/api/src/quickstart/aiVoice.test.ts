/**
 * GAPS_1126 #9 / #5, API half ($0: fake ElevenLabs over fake HTTP, fake db / storage, no network, no database).
 */
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CachedSpeechToText, CachedTextToSpeech, ElevenLabsPausedError, ElevenLabsSpeechToText, ElevenLabsTextToSpeech, appendElevenLabsSpend, elevenLabsSpentUsd } from "@frameloop/providers";
import { aiVoiceFor, checkDialogue, lipSyncEstimateUsd, normalizePlan, ShotListSchema, shotSpans, speechForShot, type FilmInputs, type ShotList } from "@frameloop/shared";
import { aiVoiceShotsLipSync, dialogueFromWords, MockAiVoice, pendingLines, renderAiVoice, silentWav, spokenWindow, storageCache, trackArgs, transcribePlanVoice, type AssetDb, type TrackLayer, type TrackPiece } from "./aiVoice";
import { aiVoicePlanUsd } from "./estimate";

const KEY = "sk_test_SECRET_abcdef";
const tokyo = (): ShotList => normalizePlan({ ...ShotListSchema.parse(JSON.parse(readFileSync(join(__dirname, "../../../../fixtures/llm/shotlist/transition-tokyo.json"), "utf8"))), style: "transition", specVersion: 2 });
/** sh1 (medium) Arun talks, sh3 (wide) Arun calls out: a voice-over line */
const scripted = (): ShotList => {
  const l = tokyo();
  [4, 3, 5, 4, 2, 5].forEach((d, i) => { l.shots[i]!.durationSec = d; });
  l.shots[0]!.scriptText = 'Arun looks up. ARUN: "Okay, watch this."';
  l.shots[2]!.scriptText = 'Wide: Arun runs off, "Come on!"';
  return l;
};
const m5: FilmInputs = { photos: ["p1"], script: "the script" };

function fakeEleven() {
  const sent: { url: string; headers: Record<string, string>; body?: unknown }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    sent.push({ url, headers: { ...(init?.headers as Record<string, string>) }, ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}) });
    if (url.includes("/with-timestamps")) {
      const text = (JSON.parse(init!.body as string) as { text: string }).text;
      const chars = [...text];
      const a = { characters: chars, character_start_times_seconds: chars.map((_, i) => 0.3 + i * 0.06), character_end_times_seconds: chars.map((_, i) => 0.3 + (i + 1) * 0.06) };
      return new Response(JSON.stringify({ audio_base64: Buffer.from(`mp3:${text}`).toString("base64"), alignment: a, normalized_alignment: a }), { status: 200 });
    }
    if (url.endsWith("/v1/speech-to-text")) return new Response(JSON.stringify({ text: "...", audio_duration_secs: 12, words: [
      { text: "Okay", type: "word", start: 0.5, end: 0.8, speaker_id: "speaker_0" }, { text: "guys.", type: "word", start: 0.85, end: 1.2, speaker_id: "speaker_0" },
      { text: "No", type: "word", start: 7.6, end: 7.8, speaker_id: "speaker_1" }, { text: "way!", type: "word", start: 7.85, end: 8.2, speaker_id: "speaker_1" },
    ] }), { status: 200 });
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  return { sent, auth: { apiKey: KEY, fetchFn } };
}

function fakeDb(owner = "u1") {
  const assets = new Map<string, { id: string; userId: string; storageKey: string; mimeType: string; kind: string; consentAt: Date | null }>();
  assets.set("rec1", { id: "rec1", userId: owner, storageKey: "users/u1/rec1.wav", mimeType: "audio/wav", kind: "audio", consentAt: null });
  let n = 0;
  const db = {
    userAsset: {
      findFirst: async ({ where }: { where: { userId: string; storageKey: string } }) => [...assets.values()].find((a) => a.userId === where.userId && a.storageKey === where.storageKey) ?? null,
      findUnique: async ({ where }: { where: { id: string } }) => assets.get(where.id) ?? null,
      create: async ({ data }: { data: { userId: string; storageKey: string; mimeType: string; kind: string } }) => { const id = `tts${++n}`; assets.set(id, { id, consentAt: null, ...data }); return { id }; },
    },
  };
  return { db: db as unknown as AssetDb, assets };
}
function memStorage() {
  const m = new Map<string, Buffer>([["users/u1/rec1.wav", Buffer.from("recording")]]);
  return { m, get: async (k: string) => { const b = m.get(k); if (!b) throw new Error("missing"); return b; }, put: async (k: string, b: Buffer) => { m.set(k, b); }, head: async (k: string) => (m.has(k) ? { size: m.get(k)!.length } : null) };
}

/** A fake track layer (the fake ElevenLabs audio is not decodable): records the pieces, returns their description. */
function fakeLayer() {
  const calls: { pieces: TrackPiece[]; totalSec: number }[] = [];
  const fn: TrackLayer = async (pieces, totalSec) => { calls.push({ pieces, totalSec }); return Buffer.from(JSON.stringify({ at: pieces.map((p) => [p.atSec, p.inSec, p.outSec, p.audio.toString()]), totalSec })); };
  return { calls, fn };
}
/** A voice that speaks a 440 Hz tone (real 16 kHz WAV) for its words, so placements can be measured on the decoded track. */
class ToneVoice extends MockAiVoice {
  override async speak(input: Parameters<MockAiVoice["speak"]>[0]) {
    const r = await super.speak(input);
    const b = Buffer.from(r.audio);
    const n = (b.length - 44) / 2;
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / 16000) * 16000), 44 + i * 2);
    return { ...r, audio: b };
  }
}
/** 16-bit mono PCM of a WAV (the "data" chunk), as -1..1 floats. */
function wavPcm(wav: Buffer): Float32Array {
  let at = 12;
  while (at < wav.length - 8 && wav.toString("ascii", at, at + 4) !== "data") at += 8 + wav.readUInt32LE(at + 4);
  const n = Math.floor(Math.min(wav.readUInt32LE(at + 4), wav.length - at - 8) / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = wav.readInt16LE(at + 8 + i * 2) / 32768;
  return out;
}
const rms = (pcm: Float32Array, from: number, to: number, rate = 48000) => {
  const a = Math.max(0, Math.round(from * rate)), b = Math.min(pcm.length, Math.round(to * rate));
  let t = 0;
  for (let i = a; i < b; i++) t += pcm[i]! * pcm[i]!;
  return b > a ? Math.sqrt(t / (b - a)) : 0;
};

let dir: string | undefined;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

describe("GAPS_1126 #9: the AI voice rendered at approve", () => {
  it("the lines become ONE continuous tts voice track with per-line timings; each talking shot keeps its lip-sync slice; the wide is voice-over", async () => {
    const f = fakeEleven(), st = memStorage(), { db, assets } = fakeDb(), lay = fakeLayer();
    const plan = { ...scripted(), aiVoice: aiVoiceFor(scripted(), m5)! };
    expect(plan.aiVoice.lines.map((l) => l.shotId)).toEqual(["sh1", "sh3"]);
    const tts = new CachedTextToSpeech(new ElevenLabsTextToSpeech(f.auth), storageCache(st));
    const { plan: out, record } = await renderAiVoice({ db, storage: st, tts, layTrack: lay.fn }, plan, { userId: "u1" });
    // request: the right voice, the other line of the same speaker as context
    const calls = f.sent.filter((s) => s.url.includes("/with-timestamps"));
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toContain(`/v1/text-to-speech/${plan.aiVoice.voices[0]!.voiceId}/with-timestamps`);
    expect(calls[0]!.body).toMatchObject({ text: "Okay, watch this.", next_text: "Come on!" });
    expect(calls[1]!.body).toMatchObject({ text: "Come on!", previous_text: "Okay, watch this." });
    // the voice track: the owner's audio asset, source "tts", laid from 0 over the whole film
    expect(out.voiceTrack).toMatchObject({ source: "tts", offsetSec: 0 });
    const track = [...assets.values()].find((a) => a.id === out.voiceTrack!.assetId)!;
    expect(track).toMatchObject({ userId: "u1", kind: "audio", mimeType: "audio/wav" });
    expect(track.storageKey).toMatch(/^tts\/u1\/track-/);
    const film = shotSpans(out).at(-1)!.endSec;
    expect(lay.calls[0]!.totalSec).toBeCloseTo(film, 3);
    // each line trimmed to its words (first char at 0.3 s -> in 0.25) and placed 0.2 s into its shot
    const sh3 = shotSpans(out).find((s) => s.id === "sh3")!;
    expect(lay.calls[0]!.pieces.map((p) => [p.inSec, p.atSec])).toEqual([[0.25, 0.2], [0.25, +(sh3.startSec + 0.2).toFixed(3)]]);
    // the dialogue: per-line timings + speaker (the J / L cuts and the reaction cuts read it), the wide's line voice-over
    expect(out.dialogue).toEqual([
      { shotId: "sh1", text: "Okay, watch this.", startSec: 0.2, endSec: +(0.2 + 1.32 - 0.25).toFixed(3), speaker: "c1" },
      { shotId: "sh3", text: "Come on!", startSec: +(sh3.startSec + 0.2).toFixed(3), endSec: +(sh3.startSec + 0.2 + 0.78 - 0.25).toFixed(3), speaker: "c1", voiceOver: true },
    ]);
    expect(checkDialogue(out)).toEqual([]);
    // the lip-sync slice of sh1: cut from the lip-synced-lines track, from the shot's first frame to the last word
    const sp1 = out.shots[0]!.spec!.speech!;
    expect(sp1).toMatchObject({ tts: true, text: "Okay, watch this.", speakerId: "c1", inSec: 0, outSec: out.dialogue![0]!.endSec });
    expect(sp1.voiceOver).toBeUndefined();
    expect(assets.get(sp1.assetId)!.storageKey).toMatch(/^tts\/u1\/lip-/);
    expect(lay.calls[1]!.pieces).toHaveLength(1); // the lip track holds only the lip-synced line
    expect(out.shots[2]!.spec!.speech).toMatchObject({ tts: true, voiceOver: true, assetId: out.voiceTrack!.assetId });
    // the graph reads it like a user's recording: speechForShot -> shot_video params.speech
    expect(speechForShot(out, "sh1")).toMatchObject({ source: "shot", tts: true });
    expect(speechForShot(out, "sh3")).toMatchObject({ voiceOver: true });
    expect(record.map((r) => [r.shotId, r.voiceOver, r.cached])).toEqual([["sh1", false, false], ["sh3", true, false]]);
    expect(record[0]!.costUsd).toBeCloseTo(17 * 0.00008, 8);
    // the per-line audio is still stored (cache + record), the line asset is the owner's
    expect(st.m.get(assets.get(record[0]!.assetId)!.storageKey)!.toString()).toBe("mp3:Okay, watch this.");
    // a second approve renders nothing
    expect(pendingLines(out)).toEqual([]);
    const again = await renderAiVoice({ db, storage: st, tts, layTrack: lay.fn }, out, { userId: "u1" });
    expect(again.record).toEqual([]);
    expect(f.sent.filter((s) => s.url.includes("/with-timestamps"))).toHaveLength(2);
  });
  it("two speakers in one shot: both lines voiced in order, each in its own voice; only the on-screen speaker is lip-synced", async () => {
    const f = fakeEleven(), st = memStorage(), { db } = fakeDb(), lay = fakeLayer();
    const base = scripted();
    base.characters.push({ ...base.characters[0]!, id: "c2", name: "Mira Sen", description: "Woman in her thirties" });
    base.shots[0]!.characterIds = ["c1", "c2"];
    base.shots[0]!.scriptText = 'ARUN: "Okay, watch this."\nMIRA: "No way."\nARUN: "Told you."';
    const av = aiVoiceFor(base, m5)!;
    expect(av.lines.filter((l) => l.shotId === "sh1").map((l) => [l.speakerId, l.text])).toEqual([["c1", "Okay, watch this."], ["c2", "No way."], ["c1", "Told you."]]);
    expect(av.skipped ?? []).toEqual([]);
    const tts = new CachedTextToSpeech(new ElevenLabsTextToSpeech(f.auth), storageCache(st));
    const { plan: out, record } = await renderAiVoice({ db, storage: st, tts, layTrack: lay.fn }, { ...base, aiVoice: av }, { userId: "u1" });
    const v1 = av.voices.find((v) => v.characterId === "c1")!.voiceId!, v2 = av.voices.find((v) => v.characterId === "c2")!.voiceId!;
    expect(v1).not.toBe(v2);
    const calls = f.sent.filter((s) => s.url.includes("/with-timestamps")).map((s) => [s.url.split("/text-to-speech/")[1]!.split("/")[0], (s.body as { text: string }).text]);
    expect(calls.slice(0, 3)).toEqual([[v1, "Okay, watch this."], [v2, "No way."], [v1, "Told you."]]);
    // in order on the track, never overlapping; Mira's line is voice-over on Arun's shot
    const sh1 = out.dialogue!.filter((d) => d.shotId === "sh1");
    expect(sh1.map((d) => [d.speaker, !!d.voiceOver])).toEqual([["c1", false], ["c2", true], ["c1", false]]);
    expect(sh1[1]!.startSec).toBeGreaterThan(sh1[0]!.endSec);
    expect(sh1[2]!.startSec).toBeGreaterThan(sh1[1]!.endSec);
    expect(record.filter((r) => r.shotId === "sh1").map((r) => r.voiceOver)).toEqual([false, true, false]);
    // the full track has all 4 lines; the lip track only Arun's two on sh1 (Mira's words never move Arun's mouth)
    expect(lay.calls[0]!.pieces).toHaveLength(4);
    expect(lay.calls[1]!.pieces.map((p) => p.atSec)).toEqual([sh1[0]!.startSec, sh1[2]!.startSec]);
    const sp = out.shots[0]!.spec!.speech!;
    expect(sp).toMatchObject({ speakerId: "c1", inSec: 0, outSec: sh1[2]!.endSec, text: "Okay, watch this. Told you." });
    // the shot grew to hold all three lines
    expect(out.shots[0]!.durationSec).toBeGreaterThanOrEqual(Math.ceil(sh1[2]!.endSec + 0.3 - 1e-9));
  });
  it("real ffmpeg: the track has each line's audio at its place and silence between (tone lines, decoded back)", async () => {
    const st = memStorage(), { db } = fakeDb();
    const plan = { ...scripted(), aiVoice: aiVoiceFor(scripted(), m5)! };
    const { plan: out } = await renderAiVoice({ db, storage: st, tts: new ToneVoice() }, plan, { userId: "u1" });
    const trackKey = [...st.m.keys()].find((k) => k.includes("/track-"))!;
    const pcm = wavPcm(st.m.get(trackKey)!);
    const film = shotSpans(out).at(-1)!.endSec;
    expect(pcm.length / 48000).toBeCloseTo(film, 1);
    const [a, b] = out.dialogue!;
    expect(rms(pcm, a!.startSec + 0.05, a!.endSec - 0.05)).toBeGreaterThan(0.1);
    expect(rms(pcm, b!.startSec + 0.05, b!.endSec - 0.05)).toBeGreaterThan(0.1);
    expect(rms(pcm, a!.endSec + 0.05, b!.startSec - 0.05)).toBeLessThan(0.001);
    expect(rms(pcm, 0, a!.startSec - 0.03)).toBeLessThan(0.001);
    // the lip track: only sh1's line (the wide's line is voice-over: silent there)
    const lip = wavPcm(st.m.get([...st.m.keys()].find((k) => k.includes("/lip-"))!)!);
    expect(rms(lip, a!.startSec + 0.05, a!.endSec - 0.05)).toBeGreaterThan(0.1);
    expect(rms(lip, b!.startSec + 0.05, b!.endSec - 0.05)).toBeLessThan(0.001);
  });
  it("a re-plan with the same lines hits the cache ($0, no call) and reuses the stored assets", async () => {
    const f = fakeEleven(), st = memStorage(), { db } = fakeDb(), lay = fakeLayer();
    const tts = new CachedTextToSpeech(new ElevenLabsTextToSpeech(f.auth), storageCache(st));
    const plan = { ...scripted(), aiVoice: aiVoiceFor(scripted(), m5)! };
    const a = await renderAiVoice({ db, storage: st, tts, layTrack: lay.fn }, plan, { userId: "u1" });
    const b = await renderAiVoice({ db, storage: st, tts, layTrack: lay.fn }, plan, { userId: "u1" });
    expect(b.record.every((r) => r.cached && r.costUsd === 0)).toBe(true);
    expect(b.record.map((r) => r.assetId)).toEqual(a.record.map((r) => r.assetId));
    expect(b.plan.voiceTrack!.assetId).toBe(a.plan.voiceTrack!.assetId);
    expect(f.sent).toHaveLength(2);
    // one line changed: only that line is sent again
    const changed = { ...a.plan, aiVoice: { ...a.plan.aiVoice!, lines: a.plan.aiVoice!.lines.map((l, i) => (i ? { ...l, text: "Come on, now!" } : l)) } };
    expect(pendingLines(changed)).toHaveLength(2);
    const c = await renderAiVoice({ db, storage: st, tts, layTrack: lay.fn }, changed, { userId: "u1" });
    expect(c.record[1]).toMatchObject({ cached: false });
    expect(c.plan.dialogue![1]!.text).toBe("Come on, now!");
    expect(c.plan.voiceTrack!.assetId).not.toBe(a.plan.voiceTrack!.assetId);
  });
  it("cap: the render stops with a pause before the call, nothing is swapped; the ledger lines are the spend source", async () => {
    dir = mkdtempSync(join(tmpdir(), "el-api-"));
    const file = join(dir, "ledger.jsonl");
    const f = fakeEleven(), st = memStorage(), { db } = fakeDb();
    const tts = new ElevenLabsTextToSpeech(f.auth, { budget: { capUsd: 0.0015, spentUsd: () => elevenLabsSpentUsd(file) }, ledger: (l) => appendElevenLabsSpend(file, l) });
    const plan = { ...scripted(), aiVoice: aiVoiceFor(scripted(), m5)! };
    const err = await renderAiVoice({ db, storage: st, tts }, plan, { userId: "u1" }).catch((e) => e);
    // line 1 ($0.00136) fits; line 2 ($0.00064) would pass the $0.0015 cap
    expect(err).toBeInstanceOf(ElevenLabsPausedError);
    expect(f.sent).toHaveLength(1);
    const lines = readFileSync(file, "utf8").trim().split("\n").map((x) => JSON.parse(x));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ app: "elevenlabs", jobUsd: 0.00136 });
    expect(readFileSync(file, "utf8")).not.toContain(KEY);
  });
  it("a clone only from the owner's own recording with consent; someone else's sample is refused before any call", async () => {
    const st = memStorage(), { db } = fakeDb();
    const tts = new MockAiVoice();
    const plan = { ...scripted(), aiVoice: aiVoiceFor(scripted(), { ...m5, voice: { kind: "clone", sampleAssetId: "rec1", consentAt: "2026-11-26T10:00:00Z" } })! };
    expect(plan.aiVoice.voices[0]).toMatchObject({ kind: "clone", sampleAssetId: "rec1" });
    const ok = await renderAiVoice({ db, storage: st, tts }, plan, { userId: "u1" });
    expect(ok.record[0]!.voice).toBe("MOCKCLONE01");
    const other = fakeDb("someone-else");
    await expect(renderAiVoice({ db: other.db, storage: st, tts }, plan, { userId: "u1" })).rejects.toThrow(/not your own upload/);
  });
  it("the mock voice is real WAV audio (ffmpeg can read it), evenly timed", async () => {
    const r = await new MockAiVoice().speak({ text: "one two three", voiceId: "x" });
    expect(r.audio.subarray(0, 4).toString()).toBe("RIFF");
    expect(r.audio.length).toBe(44 + Math.round(1.4 * 16000) * 2);
    expect(silentWav(1).readUInt32LE(24)).toBe(16000);
    expect(spokenWindow([], 2)).toEqual({ inSec: 0, outSec: 2 });
    // the track's ffmpeg arguments: an argument list, each piece trimmed + delayed, mixed unscaled, padded to the film
    const args = trackArgs(["a.mp3", "b.mp3"], [{ inSec: 0.25, outSec: 1.3, atSec: 0.2 }, { inSec: 0, outSec: 1, atSec: 7.45 }], 23, "t.wav");
    const fc = args[args.indexOf("-filter_complex") + 1]!;
    expect(fc).toContain("adelay=200|200[p0]");
    expect(fc).toContain("adelay=7450|7450[p1]");
    expect(fc).toContain("amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,apad=whole_dur=23.000,atrim=end=23.000[out]");
    const one = trackArgs(["a.wav"], [{ inSec: 0, outSec: 1, atSec: 0 }], 5, "t.wav");
    expect(one[one.indexOf("-filter_complex") + 1]).toBe("[0:a]atrim=start=0.000:end=1.000,asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=mono,adelay=0|0[p0];[p0]apad=whole_dur=5.000,atrim=end=5.000[out]");
  });
  it("estimate: the TTS characters + the lip sync of the talking AI shots (with FAL_KEY); rendered lines are not counted twice", async () => {
    const plan = { ...scripted(), aiVoice: aiVoiceFor(scripted(), m5)! };
    const tts = (17 + 8) * 0.00008;
    expect(aiVoicePlanUsd(plan, {})).toBeCloseTo(tts, 4);
    expect(aiVoicePlanUsd(plan, { FAL_KEY: "k" })).toBeCloseTo(tts + lipSyncEstimateUsd(4), 4);
    expect(aiVoiceShotsLipSync(plan, lipSyncEstimateUsd)).toBeCloseTo(lipSyncEstimateUsd(4), 6);
    const { plan: done } = await renderAiVoice({ db: fakeDb().db, storage: memStorage(), tts: new MockAiVoice() }, plan, { userId: "u1" });
    expect(aiVoicePlanUsd(done, { FAL_KEY: "k" })).toBe(0);
    expect(aiVoicePlanUsd(tokyo(), { FAL_KEY: "k" })).toBe(0);
  });
});

describe("GAPS_1126 #5: words from a real recording", () => {
  it("the voice track -> dialogue on the film timeline, a line per speaker, on the shot it starts in; cached by content hash", async () => {
    const f = fakeEleven(), st = memStorage(), { db } = fakeDb();
    const stt = new CachedSpeechToText(new ElevenLabsSpeechToText(f.auth), storageCache(st));
    const plan: ShotList = { ...scripted(), voiceTrack: { assetId: "rec1", source: "audio", offsetSec: 0 } };
    const r = await transcribePlanVoice({ db, storage: st, stt }, plan, { userId: "u1" });
    expect(r.note).toBeUndefined();
    expect(r.plan.dialogue).toEqual([
      { shotId: "sh1", text: "Okay guys.", startSec: 0.5, endSec: 1.2, speaker: "speaker_0" },
      { shotId: "sh3", text: "No way!", startSec: 7.6, endSec: 8.2, speaker: "speaker_1", voiceOver: true },
    ]);
    expect(r.record[0]).toMatchObject({ source: "audio", words: 4, lines: 2, durationSec: 12, cached: false });
    expect(f.sent[0]!.headers["xi-api-key"]).toBe(KEY);
    // the same recording again (a re-plan): no second call
    const again = await transcribePlanVoice({ db, storage: st, stt }, plan, { userId: "u1" });
    expect(again.record[0]).toMatchObject({ cached: true, costUsd: 0 });
    expect(f.sent).toHaveLength(1);
  });
  it("offset and real footage: words before the film are dropped; a line on the real opening is voice-over", () => {
    const plan: ShotList = { ...scripted(), voiceTrack: { assetId: "rec1", source: "world_a", offsetSec: 0.4 } };
    plan.shots[0]!.spec = { ...plan.shots[0]!.spec, realFootage: { assetId: "rec1", assetKey: "k", inSec: 0, outSec: 4 } };
    const d = dialogueFromWords(plan, [{ text: "Hm.", startSec: 0.1, endSec: 0.3 }, { text: "Okay.", startSec: 1, endSec: 1.4 }])!;
    expect(d).toEqual([{ shotId: "sh1", text: "Okay.", startSec: 0.6, endSec: 1, voiceOver: true }]);
  });
  it("per-shot recordings get their words as speech.text; someone else's file or a provider error never fails the plan", async () => {
    const f = fakeEleven(), st = memStorage(), { db } = fakeDb();
    const plan = scripted();
    plan.shots[1]!.spec = { ...plan.shots[1]!.spec, speech: { assetId: "rec1", inSec: 0, outSec: 2 } };
    const r = await transcribePlanVoice({ db, storage: st, stt: new ElevenLabsSpeechToText(f.auth) }, plan, { userId: "u1" });
    expect(r.plan.shots[1]!.spec!.speech!.text).toBe("Okay guys.");
    const stranger = await transcribePlanVoice({ db: fakeDb("x").db, storage: st, stt: new ElevenLabsSpeechToText(f.auth) }, plan, { userId: "u1" });
    expect(stranger.record).toEqual([]);
    const broken = await transcribePlanVoice({ db, storage: st, stt: { id: "x", transcribe: async () => { throw new Error(`HTTP 500 ${"[redacted]"}`); } } }, plan, { userId: "u1" });
    expect(broken.note).toMatch(/no transcript/);
    expect(broken.plan.shots[1]!.spec!.speech!.text).toBeUndefined();
  });
});
