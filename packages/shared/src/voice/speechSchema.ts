import { z } from "zod";

/**
 * Lip-sync stream (Shayan 2026-11-26): the line a person speaks in ONE shot, in the user's own recorded voice. Set by
 * code (an uploaded recording assigned to the shot, or the per-shot recordings of input mode M3), never by the LLM.
 * The clip is generated with the mouth visible, then lip-synced to [inSec, outSec) of the recording; the edit lays that
 * same slice under the shot and ducks the music. No import from shotSpec (it imports this).
 */
export const ShotSpeechSchema = z.object({
  /** the UserAsset id of the recording (audio, or a video whose audio is used) */
  assetId: z.string().min(1).max(40),
  /** its storage key (filled by code when known; the worker looks it up from assetId otherwise) */
  assetKey: z.string().min(1).max(300).optional(),
  inSec: z.number().min(0),
  outSec: z.number().positive(),
  /** the words (shown on the card; optional) */
  text: z.string().max(500).optional(),
  /** who speaks (a character id of the shot); default the shot's first person */
  speakerId: z.string().max(40).optional(),
  /** gap #9: heard over the shot but not lip-synced (the shot cannot show a readable mouth: a wide, an insert) */
  voiceOver: z.boolean().optional(),
  /** gap #9: the line is an AI voice (ElevenLabs), not the user's own recording */
  tts: z.boolean().optional(),
});
export type ShotSpeech = z.infer<typeof ShotSpeechSchema>;
