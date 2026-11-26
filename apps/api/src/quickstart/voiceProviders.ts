/**
 * GAPS_1126 #9 / #5: the API's speech providers from its env. ElevenLabs needs ELEVENLABS_API_KEY. It runs under
 * ELEVENLABS_MAX_USD, counted over the ledger's "elevenlabs" lines, and every result is cached in object storage by
 * content hash. Mock mode uses the silent mock voice and no transcripts.
 */
import { ledgerPath } from "@frameloop/llm";
import { CachedSpeechToText, CachedTextToSpeech, elevenLabsFromEnv, elevenLabsSpentUsd, type SpeechToTextProvider } from "@frameloop/providers";
import { aiVoiceUnavailable, speechToTextUnavailable, stockVoicesFrom, type StockVoices } from "@frameloop/shared";
import type { Storage } from "@frameloop/db";
import { env } from "../env";
import { MockAiVoice, storageCache, type AiVoiceTts } from "./aiVoice";

export function aiVoiceEnv() {
  return { PROVIDER_MODE: env.PROVIDER_MODE, ELEVENLABS_API_KEY: env.ELEVENLABS_API_KEY };
}

/** GET /quickstart/voice-options: whether the AI voice and transcripts can run here (and why not). Never the key. */
export function voiceOptions() {
  const e = aiVoiceEnv();
  const tts = aiVoiceUnavailable(e), stt = e.PROVIDER_MODE === "mock" ? "mock mode: no transcripts" : speechToTextUnavailable(e);
  return { aiVoice: { available: !tts, ...(tts ? { reason: tts } : {}) }, transcripts: { available: !stt, ...(stt ? { reason: stt } : {}) }, capUsd: env.ELEVENLABS_MAX_USD };
}

export function stockVoices(): StockVoices { return stockVoicesFrom(env.ELEVENLABS_VOICES); }

export function speechProviders(storage: Pick<Storage, "get" | "put" | "head">): { tts?: AiVoiceTts; stt?: SpeechToTextProvider } {
  if (env.PROVIDER_MODE === "mock") return { tts: new MockAiVoice() };
  const file = ledgerPath();
  const pair = elevenLabsFromEnv(env, { capUsd: env.ELEVENLABS_MAX_USD, spentUsd: () => elevenLabsSpentUsd(file) }, file);
  if (!pair) return {};
  const cache = storageCache(storage);
  return { tts: new CachedTextToSpeech(pair.tts, cache), stt: new CachedSpeechToText(pair.stt, cache) };
}
