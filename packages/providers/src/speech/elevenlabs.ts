/**
 * GAPS_1126 #9 (TTS) and #5 (STT) on ElevenLabs (Shayan 2026-11-26). Plain fetch, no SDK. The endpoints, fields and
 * prices come from the public API pages; every claim has its URL in docs/research/ELEVENLABS.md (read 2026-11-26):
 * - TTS  POST /v1/text-to-speech/{voice_id}/with-timestamps  JSON {text, model_id, previous_text?, next_text?,
 *        language_code?}, query output_format; reply {audio_base64, alignment{characters[], character_start_times_seconds[],
 *        character_end_times_seconds[]}, normalized_alignment}. $0.08 / 1K characters (v2 / v3 / v4), $0.04 flash / turbo.
 * - STT  POST /v1/speech-to-text  multipart {model_id, file, timestamps_granularity, diarize, tag_audio_events,
 *        language_code?}; reply {text, language_code, words[{text, type, start, end, speaker_id}], audio_duration_secs?}.
 *        $0.20 per hour of audio.
 * - Instant voice clone  POST /v1/voices/add  multipart {name, files, description}; reply {voice_id}. The endpoint is
 *        UNVERIFIED (no API page for it was read): check it before the first real clone.
 * - Auth: the `xi-api-key` header. The key goes only into that header. It is never logged, and it is redacted from
 *   every error message.
 * Money: before each call the budget (ELEVENLABS_MAX_USD over the ledger's "elevenlabs" lines) is checked. When the
 * call would pass the cap, ElevenLabsPausedError (a quota error) is thrown. The caller waits or refuses; it never
 * swaps in another voice. Each finished call writes one ledger line through `ledger`.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { ELEVENLABS_DEFAULT_STT_MODEL, ELEVENLABS_DEFAULT_TTS_MODEL, sttUsd, ttsUsd } from "@frameloop/shared";
import { z } from "zod";
import { NetworkDownError, PermanentError, ProviderQuotaError, TransientError } from "../types";
import type { SpeechToTextProvider, SttWord, TextToSpeechProvider } from "./types";

export const ELEVENLABS_API = "https://api.elevenlabs.io";
export const ELEVENLABS_OUTPUT_FORMAT = "mp3_44100_128"; // the default format, allowed on every plan

export interface ElevenLabsAuth { apiKey: string; fetchFn?: typeof fetch; baseUrl?: string }
export interface ElevenLabsBudget { capUsd: number; spentUsd: () => number }

/** The ElevenLabs cap is reached, or this call would pass it: nothing is sent; the film waits until Shayan raises it. */
export class ElevenLabsPausedError extends ProviderQuotaError {
  readonly retryAfterMs = 30 * 60_000;
  constructor(detail: string) {
    super(`ElevenLabs paused (spend cap reached): ${detail}. Tell Shayan; nothing is voiced until he raises ELEVENLABS_MAX_USD.`);
    this.name = "ElevenLabsPausedError";
  }
}

/** Total ElevenLabs $ so far: the sum of the ledger's "elevenlabs" lines (all days). */
export function elevenLabsSpentUsd(file: string): number {
  if (!existsSync(file)) return 0;
  let total = 0;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as { app?: string; jobUsd?: number | null };
      if (e.app === "elevenlabs" && typeof e.jobUsd === "number") total += e.jobUsd;
    } catch { /* a torn line is skipped */ }
  }
  return Math.round(total * 1e6) / 1e6;
}

/** One ledger line per finished ElevenLabs call (CLAUDE.md spend ledger), like the fal lines. */
export function appendElevenLabsSpend(file: string, s: { item: string; costUsd: number; source: string }): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify({ time: new Date().toISOString(), app: "elevenlabs", item: s.item, guardUsd: null, jobUsd: Math.round(s.costUsd * 1e6) / 1e6, source: s.source }) + "\n");
}

export function checkElevenLabsBudget(budget: ElevenLabsBudget | undefined, estimateUsd: number): void {
  if (!budget) return;
  const spent = budget.spentUsd();
  if (spent + estimateUsd > budget.capUsd + 1e-9) throw new ElevenLabsPausedError(`$${spent.toFixed(4)} spent + ~$${estimateUsd.toFixed(4)} for this call > cap $${budget.capUsd.toFixed(2)}`);
}

/** A ledger writer: (item, $, source). Errors writing it are the caller's to log; the call itself already happened. */
export type ElevenLabsLedger = (line: { item: string; costUsd: number; source: string }) => void;

const NEVER_CONNECTED = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);

/** The key (and anything that looks like an xi-api-key header) removed from a message. */
export function redactKey(text: string, key: string): string {
  let out = key ? text.split(key).join("[redacted]") : text;
  out = out.replace(/(xi-api-key["']?\s*[:=]\s*["']?)[^"',\s}]+/gi, "$1[redacted]");
  return out;
}

async function call(auth: ElevenLabsAuth, path: string, init: RequestInit, what: string): Promise<unknown> {
  const url = `${(auth.baseUrl ?? ELEVENLABS_API).replace(/\/$/, "")}${path}`;
  let res: Response;
  try {
    res = await (auth.fetchFn ?? fetch)(url, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), "xi-api-key": auth.apiKey } });
  } catch (err) {
    const code = (err as { cause?: { code?: string } }).cause?.code;
    const msg = redactKey(`ElevenLabs ${what}: ${(err as Error).message}${code ? ` (${code})` : ""}`, auth.apiKey);
    if (code !== undefined && NEVER_CONNECTED.has(code)) throw new NetworkDownError(msg, code);
    throw new TransientError(msg);
  }
  const text = await res.text();
  if (!res.ok) {
    const detail = redactKey(text.slice(0, 300), auth.apiKey);
    const msg = `ElevenLabs ${what}: HTTP ${res.status} ${detail}`;
    if (res.status === 429) throw new ProviderQuotaError(msg);
    if (res.status >= 500) throw new TransientError(msg);
    throw new PermanentError(msg); // 400 / 401 / 402 / 403 / 422: retrying cannot help
  }
  try { return JSON.parse(text); } catch { throw new PermanentError(`ElevenLabs ${what}: the reply is not JSON`); }
}

const Alignment = z.object({ characters: z.array(z.string()), character_start_times_seconds: z.array(z.number()), character_end_times_seconds: z.array(z.number()) });
const TtsReply = z.object({ audio_base64: z.string().min(1), alignment: Alignment.nullable().optional(), normalized_alignment: Alignment.nullable().optional() });

/** Character timings -> word timings (a word = a run of non-space characters). Pure. */
export function wordsFromAlignment(a: z.infer<typeof Alignment> | null | undefined): SttWord[] {
  if (!a) return [];
  const out: SttWord[] = [];
  let cur: { text: string; startSec: number; endSec: number } | undefined;
  a.characters.forEach((ch, i) => {
    const s = a.character_start_times_seconds[i] ?? 0, e = a.character_end_times_seconds[i] ?? s;
    if (/\s/.test(ch)) { if (cur) out.push(cur); cur = undefined; return; }
    if (!cur) cur = { text: ch, startSec: s, endSec: e };
    else { cur.text += ch; cur.endSec = e; }
  });
  if (cur) out.push(cur);
  return out.map((w) => ({ text: w.text, startSec: +w.startSec.toFixed(3), endSec: +w.endSec.toFixed(3) }));
}

export interface SpeakInput { text: string; voiceId: string; language?: string; previousText?: string; nextText?: string; seed?: number }
export interface SpeakResult { audio: Buffer; mimeType: string; words: SttWord[]; durationSec: number; costUsd?: number; cached?: boolean }

export class ElevenLabsTextToSpeech implements TextToSpeechProvider {
  readonly id = "elevenlabs:tts";
  constructor(private readonly auth: ElevenLabsAuth, private readonly opts: { model?: string; budget?: ElevenLabsBudget; ledger?: ElevenLabsLedger } = {}) {}
  get model(): string { return this.opts.model || ELEVENLABS_DEFAULT_TTS_MODEL; }

  async speak(input: SpeakInput): Promise<SpeakResult> {
    const text = input.text.trim();
    if (!text) throw new PermanentError("ElevenLabs TTS: no text to speak");
    if (!/^[A-Za-z0-9_-]{6,80}$/.test(input.voiceId)) throw new PermanentError(`ElevenLabs TTS: "${input.voiceId.slice(0, 40)}" is not an ElevenLabs voice id`);
    const usd = ttsUsd(text.length, this.model);
    checkElevenLabsBudget(this.opts.budget, usd);
    const body = {
      text, model_id: this.model,
      ...(input.previousText ? { previous_text: input.previousText } : {}),
      ...(input.nextText ? { next_text: input.nextText } : {}),
      // language_code is not supported on multilingual_v2 (API page): sent only for the other models
      ...(input.language && this.model !== "eleven_multilingual_v2" ? { language_code: input.language } : {}),
      ...(input.seed !== undefined ? { seed: input.seed } : {}),
    };
    const raw = await call(this.auth, `/v1/text-to-speech/${encodeURIComponent(input.voiceId)}/with-timestamps?output_format=${ELEVENLABS_OUTPUT_FORMAT}`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) }, "text to speech");
    const parsed = TtsReply.safeParse(raw);
    if (!parsed.success) throw new PermanentError("ElevenLabs TTS: the reply has no audio");
    const audio = Buffer.from(parsed.data.audio_base64, "base64");
    // the original alignment matches the text we sent (normalized_alignment spells numbers out): words from it
    const words = wordsFromAlignment(parsed.data.alignment ?? parsed.data.normalized_alignment);
    const ends = (parsed.data.alignment ?? parsed.data.normalized_alignment)?.character_end_times_seconds ?? [];
    const durationSec = +(ends.length ? Math.max(...ends) : words.at(-1)?.endSec ?? 0).toFixed(3);
    this.opts.ledger?.({ item: `tts ${this.model} ${text.length} chars voice ${input.voiceId}`, costUsd: usd, source: `characters x $${(usd / Math.max(1, text.length) * 1000).toFixed(2)}/1K (elevenlabs.io/pricing/api, read 2026-11-26)` });
    return { audio, mimeType: "audio/mpeg", words, durationSec, costUsd: usd };
  }

  /**
   * An instant voice clone from the film owner's OWN recording. The caller checks that the sample belongs to the owner
   * and that consent is recorded; this refuses without `consentAt`. The clone costs no characters, so the ledger line
   * is $0 (it is included in the plan).
   */
  async cloneVoice(input: { name: string; sample: Buffer; mimeType: string; consentAt: string; ownerRef: string }): Promise<{ voiceId: string }> {
    if (!input.consentAt) throw new PermanentError("ElevenLabs clone: no recorded consent: a voice is cloned only from the owner's own recording with consent");
    checkElevenLabsBudget(this.opts.budget, 0);
    const form = new FormData();
    form.append("name", input.name.slice(0, 60));
    form.append("description", `finalshot: the account owner's own voice (owner ${input.ownerRef}), consent recorded ${input.consentAt}`);
    form.append("files", new Blob([new Uint8Array(input.sample)], { type: input.mimeType }), `sample.${extOf(input.mimeType)}`);
    const raw = await call(this.auth, "/v1/voices/add", { method: "POST", body: form }, "voice clone");
    const id = (raw as { voice_id?: unknown }).voice_id;
    if (typeof id !== "string" || !id) throw new PermanentError("ElevenLabs clone: the reply has no voice_id");
    this.opts.ledger?.({ item: `voice clone (instant) owner ${input.ownerRef}`, costUsd: 0, source: "instant voice cloning is included in the plan (elevenlabs.io/pricing, read 2026-11-26)" });
    return { voiceId: id };
  }
}

const SttReply = z.object({
  text: z.string().default(""),
  language_code: z.string().optional(),
  audio_duration_secs: z.number().optional(),
  words: z.array(z.object({ text: z.string(), type: z.string().optional(), start: z.number().nullable().optional(), end: z.number().nullable().optional(), speaker_id: z.string().nullable().optional() })).default([]),
});

export interface TranscribeInput { audio: Buffer; mimeType: string; language?: string; script?: string; durationSec?: number }
export interface TranscribeResult { text: string; words: SttWord[]; durationSec: number; costUsd?: number; language?: string; cached?: boolean }

export class ElevenLabsSpeechToText implements SpeechToTextProvider {
  readonly id = "elevenlabs:stt";
  constructor(private readonly auth: ElevenLabsAuth, private readonly opts: { model?: string; budget?: ElevenLabsBudget; ledger?: ElevenLabsLedger } = {}) {}
  get model(): string { return this.opts.model || ELEVENLABS_DEFAULT_STT_MODEL; }

  /** Words with timings and speakers (diarized). `script` is not sent: Scribe transcribes; it has no forced alignment. */
  async transcribe(input: TranscribeInput): Promise<TranscribeResult> {
    if (!input.audio.length) throw new PermanentError("ElevenLabs STT: no audio");
    checkElevenLabsBudget(this.opts.budget, sttUsd(input.durationSec ?? 0));
    const form = new FormData();
    form.append("model_id", this.model);
    form.append("file", new Blob([new Uint8Array(input.audio)], { type: input.mimeType }), `audio.${extOf(input.mimeType)}`);
    form.append("timestamps_granularity", "word");
    form.append("diarize", "true");
    form.append("tag_audio_events", "false");
    if (input.language) form.append("language_code", input.language);
    const raw = await call(this.auth, "/v1/speech-to-text", { method: "POST", body: form }, "speech to text");
    const parsed = SttReply.safeParse(raw);
    if (!parsed.success) throw new PermanentError("ElevenLabs STT: the reply has no words");
    const words: SttWord[] = parsed.data.words
      .filter((w) => (w.type ?? "word") === "word" && typeof w.start === "number" && typeof w.end === "number" && w.text.trim())
      .map((w) => ({ text: w.text.trim(), startSec: +w.start!.toFixed(3), endSec: +Math.max(w.start!, w.end!).toFixed(3), ...(w.speaker_id ? { speakerId: w.speaker_id } : {}) }));
    const durationSec = +(parsed.data.audio_duration_secs ?? input.durationSec ?? words.at(-1)?.endSec ?? 0).toFixed(3);
    const usd = sttUsd(durationSec);
    this.opts.ledger?.({ item: `stt ${this.model} ${durationSec.toFixed(1)}s audio`, costUsd: usd, source: "audio seconds x $0.20/hour (elevenlabs.io/pricing/api, read 2026-11-26)" });
    return { text: parsed.data.text, words, durationSec, costUsd: usd, ...(parsed.data.language_code ? { language: parsed.data.language_code } : {}) };
  }
}

function extOf(mime: string): string {
  if (/mpeg|mp3/.test(mime)) return "mp3";
  if (/wav/.test(mime)) return "wav";
  if (/mp4|m4a|aac/.test(mime)) return mime.startsWith("video/") ? "mp4" : "m4a";
  if (/quicktime/.test(mime)) return "mov";
  if (/webm/.test(mime)) return "webm";
  return "bin";
}

/** A content-addressed store (object storage in the apps; a Map in tests). */
export interface SpeechCache { get(key: string): Promise<Buffer | undefined>; put(key: string, bytes: Buffer, contentType: string): Promise<void> }

export const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

/**
 * The same recording is never transcribed twice: the cache key is the content hash of the audio + the model +
 * the language. A cache hit costs nothing and writes no ledger line.
 */
export class CachedSpeechToText implements SpeechToTextProvider {
  readonly id: string;
  constructor(private readonly inner: SpeechToTextProvider & { model?: string }, private readonly cache: SpeechCache) { this.id = `${inner.id}+cache`; }
  static keyOf(audio: Buffer, model: string, language?: string): string { return `speech/stt/${sha256(audio)}-${model}${language ? `-${language}` : ""}.json`; }
  async transcribe(input: TranscribeInput): Promise<TranscribeResult> {
    const key = CachedSpeechToText.keyOf(input.audio, this.inner.model ?? this.inner.id, input.language);
    const hit = await this.cache.get(key).catch(() => undefined);
    if (hit) { try { return { ...(JSON.parse(hit.toString("utf8")) as TranscribeResult), costUsd: 0, cached: true }; } catch { /* a bad entry is replaced */ } }
    const r = await this.inner.transcribe(input);
    await this.cache.put(key, Buffer.from(JSON.stringify({ text: r.text, words: r.words, durationSec: r.durationSec, ...((r as TranscribeResult).language ? { language: (r as TranscribeResult).language } : {}) })), "application/json").catch(() => undefined);
    return r;
  }
}

/** The same line in the same voice is never paid for twice: key = hash(model, voice, text, context). */
export class CachedTextToSpeech implements TextToSpeechProvider {
  readonly id: string;
  constructor(private readonly inner: TextToSpeechProvider & { model?: string; cloneVoice?: ElevenLabsTextToSpeech["cloneVoice"] }, private readonly cache: SpeechCache) { this.id = `${inner.id}+cache`; }
  static keyOf(model: string, i: SpeakInput): string { return `speech/tts/${sha256(JSON.stringify([model, i.voiceId, i.text.trim(), i.previousText ?? "", i.nextText ?? "", i.language ?? "", i.seed ?? null]))}`; }
  async speak(input: SpeakInput): Promise<SpeakResult> {
    const key = CachedTextToSpeech.keyOf(this.inner.model ?? this.inner.id, input);
    const [meta, audio] = await Promise.all([this.cache.get(`${key}.json`).catch(() => undefined), this.cache.get(`${key}.mp3`).catch(() => undefined)]);
    if (meta && audio) { try { const m = JSON.parse(meta.toString("utf8")) as Omit<SpeakResult, "audio">; return { ...m, audio, costUsd: 0, cached: true }; } catch { /* replaced below */ } }
    const r = await this.inner.speak(input);
    await this.cache.put(`${key}.mp3`, r.audio, r.mimeType).catch(() => undefined);
    await this.cache.put(`${key}.json`, Buffer.from(JSON.stringify({ mimeType: r.mimeType, words: r.words, durationSec: r.durationSec })), "application/json").catch(() => undefined);
    return r;
  }
  /** Clones are cached by the sample's content hash (one clone per recording). */
  async cloneVoice(input: Parameters<ElevenLabsTextToSpeech["cloneVoice"]>[0]): Promise<{ voiceId: string; cached?: boolean }> {
    if (!this.inner.cloneVoice) throw new PermanentError(`${this.inner.id} cannot clone voices`);
    const key = `speech/clone/${sha256(input.sample)}.json`;
    const hit = await this.cache.get(key).catch(() => undefined);
    if (hit) { try { return { voiceId: (JSON.parse(hit.toString("utf8")) as { voiceId: string }).voiceId, cached: true }; } catch { /* replaced */ } }
    const r = await this.inner.cloneVoice(input);
    await this.cache.put(key, Buffer.from(JSON.stringify({ voiceId: r.voiceId, consentAt: input.consentAt })), "application/json").catch(() => undefined);
    return r;
  }
}

/** The ElevenLabs pair from the env, or undefined without the key (today's behaviour: no AI voice, no transcripts). */
export function elevenLabsFromEnv(e: { ELEVENLABS_API_KEY?: string; ELEVENLABS_TTS_MODEL?: string; ELEVENLABS_STT_MODEL?: string }, budget: ElevenLabsBudget, ledgerFile: string, fetchFn?: typeof fetch): { tts: ElevenLabsTextToSpeech; stt: ElevenLabsSpeechToText } | undefined {
  if (!e.ELEVENLABS_API_KEY) return undefined;
  const auth = { apiKey: e.ELEVENLABS_API_KEY, ...(fetchFn ? { fetchFn } : {}) };
  const ledger: ElevenLabsLedger = (l) => appendElevenLabsSpend(ledgerFile, l);
  return {
    tts: new ElevenLabsTextToSpeech(auth, { ...(e.ELEVENLABS_TTS_MODEL ? { model: e.ELEVENLABS_TTS_MODEL } : {}), budget, ledger }),
    stt: new ElevenLabsSpeechToText(auth, { ...(e.ELEVENLABS_STT_MODEL ? { model: e.ELEVENLABS_STT_MODEL } : {}), budget, ledger }),
  };
}
