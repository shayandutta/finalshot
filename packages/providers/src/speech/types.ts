/**
 * WORKFLOWS_PLAN §4e-2 / §4j (Phase 6b): vendor-neutral speech interfaces. Vendors (Sync, Kling, VEED, fal-hosted,
 * ElevenLabs...) plug in behind these, one at a time, after a licence + data-terms check and the owner's yes. Until then
 * only the fakes exist: no paid call is possible through this module.
 *
 * Interface shape from the competitor brief (2026-11-25, vendor pages): lip sync has TWO contracts (an existing video +
 * audio, or a still image + audio); vendors differ in max source/audio length, whether they need speaking motion in the
 * source, length-mismatch handling and billing unit, so those are capability metadata, not assumptions.
 */

/** A word with its timing in the audio. */
export interface SttWord { text: string; startSec: number; endSec: number; /** diarized speaker ("speaker_0") when the vendor gives one */ speakerId?: string }

export interface SpeechToTextProvider {
  readonly id: string;
  /** Transcribe with word timestamps. `script`: the words the user says they said (forced alignment when supported). */
  transcribe(input: { audio: Buffer; mimeType: string; language?: string; script?: string; /** known length (the cap check) */ durationSec?: number }): Promise<{ text: string; words: SttWord[]; durationSec: number; costUsd?: number; cached?: boolean }>;
}

export type LipSyncMismatch = "cut_off" | "loop" | "bounce" | "silence" | "remap";

export interface LipSyncCapabilities {
  /** "video": re-renders the mouth of an existing clip; "image": animates a still face from audio */
  input: "video" | "image";
  maxSourceSec: number;
  maxAudioSec: number;
  /** the source must already show a talking head (some models fail on still sections) */
  requiresSpeakingMotion: boolean;
  /** how the vendor bills: per output second, per minute, per frame, per clip, per 5 s block or per credit */
  billing: { unit: "second" | "minute" | "frame" | "clip" | "block5s" | "credit"; usd: number };
  mismatch: LipSyncMismatch[];
}

export interface LipSyncInput {
  /** the generated clip (silent) for input "video"; a still face for input "image" */
  video?: Buffer;
  image?: Buffer;
  /** the voice segment for this shot (the continuous track's slice under it) */
  audio: Buffer;
  /** the face to sync when several are visible (x, y, w, h as fractions of the frame) */
  faceBox?: { x: number; y: number; w: number; h: number };
  /** when the audio and the clip differ in length */
  mismatch?: LipSyncMismatch;
  seed?: number;
}

export interface LipSyncProvider {
  readonly id: string;
  readonly capabilities: LipSyncCapabilities;
  sync(input: LipSyncInput): Promise<{ video: Buffer; costUsd?: number; providerJobId?: string }>;
}

export interface TextToSpeechProvider {
  readonly id: string;
  /** Speak `text` in `voiceId` (a stock voice, or the user's own consented clone). Returns audio + its word timings. */
  speak(input: { text: string; voiceId: string; language?: string; /** the line before / after (prosody across lines) */ previousText?: string; nextText?: string; seed?: number }): Promise<{ audio: Buffer; mimeType: string; words: SttWord[]; durationSec: number; costUsd?: number; cached?: boolean }>;
}
