import { z } from "zod";

/** GAPS_1126 #1 schemas (see falRefs.ts): kept free of other imports so nodeTypes / shotList can use them. */
export const REF_MEDIA_LIMITS = { videos: 3, audios: 3, maxSec: 15, minVideoSec: 2 } as const;

export const RefVideoPlanSchema = z.object({
  assetId: z.string().min(1).max(80),
  role: z.enum(["structure", "motion"]),
  // per shot: the matching segment of the reference video (seconds in the reference)
  segments: z.array(z.object({ shotId: z.string().min(1).max(40), inSec: z.number().min(0), outSec: z.number().positive() })).max(20),
});
export type RefVideoPlan = z.infer<typeof RefVideoPlanSchema>;

const Seg = z.object({ assetId: z.string().min(1).max(80), inSec: z.number().min(0), outSec: z.number().positive() });
export const RefMediaSchema = z.object({
  videos: z.array(Seg.extend({ role: z.enum(["structure", "motion"]) })).max(REF_MEDIA_LIMITS.videos).optional(),
  audios: z.array(Seg).max(REF_MEDIA_LIMITS.audios).optional(),
});
export type RefMedia = z.infer<typeof RefMediaSchema>;

