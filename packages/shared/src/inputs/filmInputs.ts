/**
 * WORKFLOWS_PLAN §4h (Phase 6d): what the user brings. Five input modes; the pipeline adapts in CODE (not the LLM):
 *   M1 full video   -> its opening + closing shots stay REAL, the middle is generated, its whole voice track is kept
 *   M2 one end      -> a real clip as the initial shot, the final shot, or reference only (look/expressions/voice)
 *   M3 per-shot audio -> one recording per shot; each shot's length is planned to fit its clip
 *   M4 photos + audio + script -> their recording, aligned to the script
 *   M5 photos + script -> an AI voice (a stock voice, or their own clone only with a recorded sample + consent)
 * Nothing is required beyond a face (photos) and some words (a script or audio). All pure.
 */
import { z } from "zod";
import type { PreflightQuestion } from "../preflightTypes";

export const VideoUseSchema = z.enum(["full", "initial", "final", "reference"]);
export const FilmInputsSchema = z.object({
  /** Library actor assets (consented); 5-10 is ideal (§4g) */
  photos: z.array(z.string().min(1).max(40)).max(11).default([]),
  video: z.object({ assetId: z.string().min(1).max(40), use: VideoUseSchema, durationSec: z.number().positive().optional(), hasSpeech: z.boolean().optional() }).optional(),
  audio: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("continuous"), assetId: z.string().min(1).max(40), durationSec: z.number().positive().optional() }),
    z.object({ mode: z.literal("per_shot"), clips: z.array(z.object({ assetId: z.string().min(1).max(40), durationSec: z.number().positive(), shotHint: z.string().max(200).optional() })).min(1).max(20) }),
  ]).optional(),
  script: z.string().max(8000).optional(),
  voice: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("stock"), voiceId: z.string().min(1).max(80) }),
    z.object({ kind: z.literal("clone"), sampleAssetId: z.string().min(1).max(40), consentAt: z.string().min(1) }),
  ]).optional(),
  /** the user explicitly allows real and AI-voiced lines in one film (it is audible) */
  allowMixedVoice: z.boolean().optional(),
  /** M2 "reference": the user allows its speech as the film's voice */
  useReferenceVoice: z.boolean().optional(),
});
export type FilmInputs = z.infer<typeof FilmInputsSchema>;
export type InputMode = "M1" | "M2" | "M3" | "M4" | "M5";

/** The mode the inputs amount to (the composer auto-detects it; never asked as jargon). */
export function inputMode(i: FilmInputs): InputMode {
  if (i.video?.use === "full") return "M1";
  if (i.video) return "M2";
  if (i.audio?.mode === "per_shot") return "M3";
  if (i.audio?.mode === "continuous") return "M4";
  return "M5";
}

export type VoiceSource = { kind: "video"; assetId: string } | { kind: "audio"; assetId: string } | { kind: "per_shot"; assetIds: string[] } | { kind: "clone"; sampleAssetId: string } | { kind: "stock"; voiceId: string };

/** The default stock voice when M5 gives none (a placeholder id until the TTS vendor is picked, §8 decision 8). */
export const DEFAULT_STOCK_VOICE = "stock:neutral-1";

/**
 * Exactly one voice source per film (§4h-1): real video audio > uploaded audio (continuous or per shot) > the user's own
 * consented clone > a stock voice. A reference-only video gives its voice only when the user allows it.
 */
export function resolveVoiceSource(i: FilmInputs): VoiceSource {
  const videoVoice = i.video && i.video.hasSpeech !== false && (i.video.use !== "reference" || i.useReferenceVoice);
  if (i.video && videoVoice) return { kind: "video", assetId: i.video.assetId };
  if (i.audio?.mode === "continuous") return { kind: "audio", assetId: i.audio.assetId };
  if (i.audio?.mode === "per_shot") return { kind: "per_shot", assetIds: i.audio.clips.map((c) => c.assetId) };
  if (i.voice?.kind === "clone") return { kind: "clone", sampleAssetId: i.voice.sampleAssetId };
  return { kind: "stock", voiceId: i.voice?.kind === "stock" ? i.voice.voiceId : DEFAULT_STOCK_VOICE };
}

/**
 * Plain questions for unclear combinations, before any paid step (§4h-7). Empty = clear. Written for the user (no "M3",
 * no "STT"), each a question the composer shows with buttons. Round 2c: never a refusal; preflight() carries the
 * one-tap fixes (inputQuestions), this is the text only.
 */
export function checkInputs(i: FilmInputs): string[] {
  return inputQuestions(i).map((q) => q.text);
}

/** checkInputs with one-tap fixes (Round 2c): each option patches the inputs; "go anyway" where it makes sense. */
export function inputQuestions(i: FilmInputs): PreflightQuestion[] {
  const out: PreflightQuestion[] = [];
  if (!i.photos.length && !(i.video && i.video.use !== "reference")) out.push({ id: "inputs:who", text: "Who's in it? Add at least one photo of the person (or a video of them).", default: 1,
    options: [{ label: "Add a photo", patch: { client: "attach" } }, { label: "Invent a character", patch: { ack: "inputs:who" } }] });
  if (i.video && (i.video.use === "full" || i.video.use === "initial" || i.video.use === "final") && i.audio && i.video.hasSpeech !== false && !i.allowMixedVoice) {
    out.push({ id: "inputs:two_voices", text: i.audio.mode === "per_shot"
      ? "You gave a video with your voice and separate audio for every shot: which voice should the film use?"
      : "You gave a video with your voice and a separate recording: which one is the film's voice?",
      options: [{ label: "The video's voice", patch: { inputs: { audio: null } } }, { label: "The recording", patch: { inputs: { video: { ...i.video, hasSpeech: false } } } }, { label: "Mix both", patch: { inputs: { allowMixedVoice: true } } }] });
  }
  const hasWords = !!i.script?.trim() || !!i.audio || (!!i.video && i.video.hasSpeech !== false && (i.video.use !== "reference" || !!i.useReferenceVoice));
  if (!hasWords) out.push({ id: "inputs:words", text: "What happens, and what do you say? Add a script (or a recording of your voice).", default: 1,
    options: [{ label: "Write it now", patch: { client: "focus" } }, { label: "No spoken words", patch: { ack: "inputs:words" } }] });
  if (i.voice?.kind === "clone" && !i.voice.consentAt) out.push({ id: "inputs:clone_consent", text: "A cloned voice needs your OK that it is your own voice (or that you have permission).",
    options: [{ label: "It's my voice / I have permission", patch: { inputs: { voice: { ...i.voice, consentAt: "now" } } } }, { label: "Use a stock voice", patch: { inputs: { voice: { kind: "stock", voiceId: DEFAULT_STOCK_VOICE } } } }] });
  if (i.voice && i.audio && !i.allowMixedVoice) out.push({ id: "inputs:recording_and_ai", text: "You recorded your voice and also picked an AI voice: use your recording, or mix both? (mixing is audible)", default: 0,
    options: [{ label: "Use my recording", patch: { inputs: { voice: null } } }, { label: "Mix both", patch: { inputs: { allowMixedVoice: true } } }] });
  if (i.video?.use === "full" && (i.video.durationSec ?? Infinity) < 6) out.push({ id: "inputs:short_video", text: "That video is very short to keep both an opening and an ending: use it as the start, the end, or just as a reference?", default: 0,
    options: (["initial", "final", "reference"] as const).map((use) => ({ label: use === "initial" ? "The start" : use === "final" ? "The end" : "Just a reference", patch: { inputs: { video: { ...i.video!, use } } } })) });
  return out;
}

/** Veo's longest clip: a recording longer than this is split into two angles with the voice running on (§4h-2). */
export const MAX_CLIP_SEC = 8;
export const AUDIO_HANDLE_SEC = 0.4;

/**
 * M3: each shot's length = its recording (+ up to 0.4 s of handle), never cut short; a recording longer than the
 * engine's longest clip becomes two shots (two angles) with the voice continuous across the cut. Pure.
 */
export function perShotDurations(clips: { durationSec: number }[], maxClipSec = MAX_CLIP_SEC): { clip: number; part: 1 | 2; durationSec: number }[] {
  return clips.flatMap((c, k) => {
    const want = c.durationSec + AUDIO_HANDLE_SEC;
    if (want <= maxClipSec) return [{ clip: k, part: 1 as const, durationSec: Math.ceil(want) }];
    const half = Math.ceil(want / 2);
    return [{ clip: k, part: 1 as const, durationSec: half }, { clip: k, part: 2 as const, durationSec: Math.ceil(want - half) }];
  });
}
