import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NetworkDownError, PermanentError, ProviderQuotaError } from "../types";
import { appendElevenLabsSpend, CachedSpeechToText, CachedTextToSpeech, ElevenLabsPausedError, ElevenLabsSpeechToText, ElevenLabsTextToSpeech, elevenLabsFromEnv, elevenLabsSpentUsd, redactKey, wordsFromAlignment, type SpeechCache } from "./elevenlabs";

const KEY = "sk_test_SECRET_1234567890";

/** "Hi there." with character timings, as the with-timestamps reply gives them. */
function alignment(text: string, start = 0.1, step = 0.05) {
  const chars = [...text];
  return { characters: chars, character_start_times_seconds: chars.map((_, i) => +(start + i * step).toFixed(3)), character_end_times_seconds: chars.map((_, i) => +(start + (i + 1) * step).toFixed(3)) };
}

/** A fake ElevenLabs: records each request (url, headers, body); replies per path. */
function fakeEleven(opts: { status?: number; body?: string; throwCode?: string } = {}) {
  const sent: { url: string; method: string; headers: Record<string, string>; json?: unknown; form?: Record<string, unknown> }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const headers = { ...(init?.headers as Record<string, string>) };
    let json: unknown, form: Record<string, unknown> | undefined;
    if (typeof init?.body === "string") json = JSON.parse(init.body);
    if (init?.body instanceof FormData) { form = {}; for (const [k, v] of init.body.entries()) form[k] = typeof v === "string" ? v : { blob: true, type: (v as Blob).type, size: (v as Blob).size, name: (v as File).name }; }
    sent.push({ url, method: init?.method ?? "GET", headers, ...(json ? { json } : {}), ...(form ? { form } : {}) });
    if (opts.throwCode) throw Object.assign(new TypeError("fetch failed"), { cause: { code: opts.throwCode } });
    if (opts.status && opts.status !== 200) return new Response(opts.body ?? `{"detail":"bad","echo":"xi-api-key: ${KEY}"}`, { status: opts.status });
    if (url.includes("/with-timestamps")) {
      const text = (json as { text: string }).text;
      return new Response(JSON.stringify({ audio_base64: Buffer.from(`mp3:${text}`).toString("base64"), alignment: alignment(text), normalized_alignment: alignment(text) }), { status: 200 });
    }
    if (url.endsWith("/v1/speech-to-text")) {
      return new Response(JSON.stringify({ language_code: "en", text: "Hi there. Hey", audio_duration_secs: 3.6, words: [
        { text: "Hi", type: "word", start: 0.2, end: 0.4, speaker_id: "speaker_0" }, { text: " ", type: "spacing", start: 0.4, end: 0.45 },
        { text: "there.", type: "word", start: 0.45, end: 0.8, speaker_id: "speaker_0" }, { text: "(laughs)", type: "audio_event", start: 0.9, end: 1.2 },
        { text: "Hey", type: "word", start: 1.5, end: 1.7, speaker_id: "speaker_1" },
      ] }), { status: 200 });
    }
    if (url.endsWith("/v1/voices/add")) return new Response(JSON.stringify({ voice_id: "CLONEVOICE01" }), { status: 200 });
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  return { sent, auth: { apiKey: KEY, fetchFn } };
}

function memCache(): SpeechCache & { m: Map<string, Buffer> } {
  const m = new Map<string, Buffer>();
  return { m, get: async (k) => m.get(k), put: async (k, b) => { m.set(k, b); } };
}

let dir: string | undefined;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });
const ledgerFile = () => { dir = mkdtempSync(join(tmpdir(), "el-ledger-")); return join(dir, "ledger.jsonl"); };

describe("ElevenLabs TTS (with-timestamps)", () => {
  it("request shape: POST /v1/text-to-speech/{voice}/with-timestamps, xi-api-key header, JSON body, mp3 output", async () => {
    const f = fakeEleven();
    const r = await new ElevenLabsTextToSpeech(f.auth).speak({ text: "Hi there.", voiceId: "21m00Tcm4TlvDq8ikWAM", previousText: "Okay." });
    expect(f.sent).toHaveLength(1);
    const s = f.sent[0]!;
    expect(s.method).toBe("POST");
    expect(s.url).toBe("https://api.elevenlabs.io/v1/text-to-speech/21m00Tcm4TlvDq8ikWAM/with-timestamps?output_format=mp3_44100_128");
    expect(s.headers["xi-api-key"]).toBe(KEY);
    expect(s.headers["Content-Type"]).toBe("application/json");
    expect(s.json).toEqual({ text: "Hi there.", model_id: "eleven_multilingual_v2", previous_text: "Okay." });
    expect(r.audio.toString()).toBe("mp3:Hi there.");
    expect(r.mimeType).toBe("audio/mpeg");
    expect(r.costUsd).toBeCloseTo(9 * 0.00008, 8);
  });
  it("timing mapping: character timings -> words; duration = the last character's end", async () => {
    const f = fakeEleven();
    const r = await new ElevenLabsTextToSpeech(f.auth).speak({ text: "Hi there.", voiceId: "21m00Tcm4TlvDq8ikWAM" });
    expect(r.words).toEqual([{ text: "Hi", startSec: 0.1, endSec: 0.2 }, { text: "there.", startSec: 0.25, endSec: 0.55 }]);
    expect(r.durationSec).toBe(0.55);
    expect(wordsFromAlignment(null)).toEqual([]);
  });
  it("language_code only on models that take it; a non-ElevenLabs voice id is refused before any call", async () => {
    const f = fakeEleven();
    await new ElevenLabsTextToSpeech(f.auth, { model: "eleven_flash_v2_5" }).speak({ text: "Hola.", voiceId: "21m00Tcm4TlvDq8ikWAM", language: "es" });
    expect(f.sent[0]!.json).toMatchObject({ model_id: "eleven_flash_v2_5", language_code: "es" });
    await expect(new ElevenLabsTextToSpeech(f.auth).speak({ text: "x", voiceId: "stock:neutral-1" })).rejects.toBeInstanceOf(PermanentError);
    expect(f.sent).toHaveLength(1);
  });
  it("ledger line: app elevenlabs, the $ of the characters, the source; the total is summed back", async () => {
    const file = ledgerFile();
    const f = fakeEleven();
    const pair = elevenLabsFromEnv({ ELEVENLABS_API_KEY: KEY }, { capUsd: 5, spentUsd: () => elevenLabsSpentUsd(file) }, file, f.auth.fetchFn)!;
    await pair.tts.speak({ text: "Hi there.", voiceId: "21m00Tcm4TlvDq8ikWAM" });
    const lines = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ app: "elevenlabs", item: "tts eleven_multilingual_v2 9 chars voice 21m00Tcm4TlvDq8ikWAM", guardUsd: null, jobUsd: 0.00072 });
    expect(lines[0].source).toMatch(/elevenlabs\.io\/pricing\/api/);
    expect(elevenLabsSpentUsd(file)).toBeCloseTo(0.00072, 8);
    expect(readFileSync(file, "utf8")).not.toContain(KEY);
  });
  it("cap refusal: nothing is sent, a quota-type pause (never another voice)", async () => {
    const file = ledgerFile();
    appendElevenLabsSpend(file, { item: "earlier", costUsd: 4.9999, source: "test" });
    const f = fakeEleven();
    const tts = new ElevenLabsTextToSpeech(f.auth, { budget: { capUsd: 5, spentUsd: () => elevenLabsSpentUsd(file) } });
    const err = await tts.speak({ text: "A line long enough to pass the cap.", voiceId: "21m00Tcm4TlvDq8ikWAM" }).catch((e) => e);
    expect(err).toBeInstanceOf(ElevenLabsPausedError);
    expect(err).toBeInstanceOf(ProviderQuotaError);
    expect((err as Error).message).toMatch(/ELEVENLABS_MAX_USD/);
    expect(f.sent).toHaveLength(0);
  });
  it("the key never appears in an error (echoed body redacted); 401 is permanent, 429 a quota wait, DNS down a network pause", async () => {
    const e401 = await new ElevenLabsTextToSpeech(fakeEleven({ status: 401 }).auth).speak({ text: "Hi.", voiceId: "21m00Tcm4TlvDq8ikWAM" }).catch((e) => e as Error);
    expect(e401).toBeInstanceOf(PermanentError);
    expect(e401.message).not.toContain(KEY);
    expect(e401.message).toContain("[redacted]");
    const e429 = await new ElevenLabsTextToSpeech(fakeEleven({ status: 429, body: "{}" }).auth).speak({ text: "Hi.", voiceId: "21m00Tcm4TlvDq8ikWAM" }).catch((e) => e);
    expect(e429).toBeInstanceOf(ProviderQuotaError);
    const dns = await new ElevenLabsTextToSpeech(fakeEleven({ throwCode: "ENOTFOUND" }).auth).speak({ text: "Hi.", voiceId: "21m00Tcm4TlvDq8ikWAM" }).catch((e) => e);
    expect(dns).toBeInstanceOf(NetworkDownError);
    expect(redactKey(`{"xi-api-key": "abc123"} and ${KEY}`, KEY)).toBe('{"xi-api-key": "[redacted]"} and [redacted]');
  });
  it("voice clone: multipart name + files + description with the consent time; refused without consent", async () => {
    const f = fakeEleven();
    const tts = new ElevenLabsTextToSpeech(f.auth);
    await expect(tts.cloneVoice({ name: "Owner", sample: Buffer.from("wav"), mimeType: "audio/wav", consentAt: "", ownerRef: "u1" })).rejects.toBeInstanceOf(PermanentError);
    expect(f.sent).toHaveLength(0);
    const r = await tts.cloneVoice({ name: "Owner", sample: Buffer.from("wav"), mimeType: "audio/wav", consentAt: "2026-11-26T10:00:00Z", ownerRef: "u1" });
    expect(r.voiceId).toBe("CLONEVOICE01");
    expect(f.sent[0]!.url).toBe("https://api.elevenlabs.io/v1/voices/add");
    expect(f.sent[0]!.form).toMatchObject({ name: "Owner", files: { blob: true, type: "audio/wav", name: "sample.wav" } });
    expect(String(f.sent[0]!.form!.description)).toContain("consent recorded 2026-11-26T10:00:00Z");
  });
});

describe("ElevenLabs Scribe STT", () => {
  it("request shape: multipart model_id scribe_v2, file, word timestamps, diarize; words only (no spacing / events), speakers kept", async () => {
    const f = fakeEleven();
    const r = await new ElevenLabsSpeechToText(f.auth).transcribe({ audio: Buffer.from("wavbytes"), mimeType: "audio/wav", language: "en" });
    const s = f.sent[0]!;
    expect(s.url).toBe("https://api.elevenlabs.io/v1/speech-to-text");
    expect(s.headers["xi-api-key"]).toBe(KEY);
    expect(s.form).toEqual({ model_id: "scribe_v2", file: { blob: true, type: "audio/wav", size: 8, name: "audio.wav" }, timestamps_granularity: "word", diarize: "true", tag_audio_events: "false", language_code: "en" });
    expect(r.words).toEqual([{ text: "Hi", startSec: 0.2, endSec: 0.4, speakerId: "speaker_0" }, { text: "there.", startSec: 0.45, endSec: 0.8, speakerId: "speaker_0" }, { text: "Hey", startSec: 1.5, endSec: 1.7, speakerId: "speaker_1" }]);
    expect(r.durationSec).toBe(3.6);
    expect(r.costUsd).toBeCloseTo((3.6 / 3600) * 0.2, 8);
  });
  it("cache by content hash: the same recording is transcribed once; a hit costs $0 and writes no ledger line", async () => {
    const file = ledgerFile();
    const f = fakeEleven();
    const cache = memCache();
    const stt = new CachedSpeechToText(new ElevenLabsSpeechToText(f.auth, { ledger: (l) => appendElevenLabsSpend(file, l) }), cache);
    const a = await stt.transcribe({ audio: Buffer.from("same"), mimeType: "audio/wav" });
    const b = await stt.transcribe({ audio: Buffer.from("same"), mimeType: "audio/wav" });
    expect(f.sent).toHaveLength(1);
    expect(b).toMatchObject({ cached: true, costUsd: 0, words: a.words });
    expect(readFileSync(file, "utf8").trim().split("\n")).toHaveLength(1);
    await stt.transcribe({ audio: Buffer.from("other"), mimeType: "audio/wav" });
    expect(f.sent).toHaveLength(2);
    expect([...cache.m.keys()].every((k) => k.startsWith("speech/stt/"))).toBe(true);
  });
  it("cap refusal on a known length before anything is sent", async () => {
    const f = fakeEleven();
    const err = await new ElevenLabsSpeechToText(f.auth, { budget: { capUsd: 0.001, spentUsd: () => 0 } }).transcribe({ audio: Buffer.from("x"), mimeType: "audio/wav", durationSec: 3600 }).catch((e) => e);
    expect(err).toBeInstanceOf(ElevenLabsPausedError);
    expect(f.sent).toHaveLength(0);
  });
});

describe("TTS cache and availability", () => {
  it("the same line in the same voice is paid once; another voice or wording is a new call; clones cached per recording", async () => {
    const f = fakeEleven();
    const tts = new CachedTextToSpeech(new ElevenLabsTextToSpeech(f.auth), memCache());
    const a = await tts.speak({ text: "Hi there.", voiceId: "21m00Tcm4TlvDq8ikWAM" });
    const b = await tts.speak({ text: "Hi there.", voiceId: "21m00Tcm4TlvDq8ikWAM" });
    expect(b).toMatchObject({ cached: true, costUsd: 0, durationSec: a.durationSec, words: a.words });
    expect(b.audio.equals(a.audio)).toBe(true);
    await tts.speak({ text: "Hi there.", voiceId: "JBFqnCBsd6RMkjVDRZzb" });
    expect(f.sent).toHaveLength(2);
    await tts.cloneVoice({ name: "O", sample: Buffer.from("rec"), mimeType: "audio/wav", consentAt: "t", ownerRef: "u" });
    const again = await tts.cloneVoice({ name: "O", sample: Buffer.from("rec"), mimeType: "audio/wav", consentAt: "t", ownerRef: "u" });
    expect(again).toEqual({ voiceId: "CLONEVOICE01", cached: true });
    expect(f.sent).toHaveLength(3);
  });
  it("no key = no providers (the app keeps today's behaviour)", () => {
    expect(elevenLabsFromEnv({}, { capUsd: 5, spentUsd: () => 0 }, "x")).toBeUndefined();
  });
});
