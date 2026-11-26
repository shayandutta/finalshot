import { z } from "zod";

/** GAPS_1126 #9: the plan's AI voice (set by code at plan time, never by the LLM; rendered at approve). See aiVoice.ts. */
export const AiVoiceSchema = z.object({
  provider: z.literal("elevenlabs"),
  /** the voice per character; kind "clone" = the film owner's own consented recording (voiceId filled at render) */
  voices: z.array(z.object({
    characterId: z.string().min(1).max(40),
    kind: z.enum(["stock", "clone"]),
    voiceId: z.string().max(80).optional(),
    sampleAssetId: z.string().max(40).optional(),
    consentAt: z.string().max(40).optional(),
  })).max(8),
  /** the spoken lines in film order; a shot may carry several (Leftovers L2: every speaker voiced, in the order written) */
  lines: z.array(z.object({ shotId: z.string().min(1).max(40), speakerId: z.string().min(1).max(40), text: z.string().min(1).max(500) })).max(20),
  /** lines found but not voiced, and why (no person in the shot, more than 20 lines, ...) */
  skipped: z.array(z.string().max(200)).max(20).optional(),
});
export type AiVoice = z.infer<typeof AiVoiceSchema>;

