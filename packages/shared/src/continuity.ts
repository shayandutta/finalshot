import { z } from "zod";

/**
 * Continuity verdicts (SPEC §6.3). The vision model sees the character sheet(s),
 * the location ref and two frames of the shot, in ONE call per shot
 * (SPEC_ADDENDUM A3), and returns one verdict per frame.
 */
export const VerdictSchema = z.object({
  sameFace: z.number().min(0).max(10),
  outfitMatches: z.boolean(),
  settingConsistent: z.boolean(),
  reason: z.string().min(1).max(200),
});
export type Verdict = z.infer<typeof VerdictSchema>;

export const ContinuityReplySchema = z.object({ frames: z.array(VerdictSchema).length(2) });
export type ContinuityReply = z.infer<typeof ContinuityReplySchema>;

export const MAX_REASON_WORDS = 15;

/** Extra rule for the repair loop: reasons must be short (≤ 15 words). */
export function checkContinuityReply(reply: ContinuityReply): string[] {
  return reply.frames.flatMap((f, i) => {
    const words = f.reason.trim().split(/\s+/).length;
    return words > MAX_REASON_WORDS ? [`frames.${i}.reason has ${words} words; use at most ${MAX_REASON_WORDS}`] : [];
  });
}

export type ContinuityScore = "green" | "amber" | "red";

export interface ShotVerdict {
  score: ContinuityScore;
  sameFace: number;
  outfitMatches: boolean;
  settingConsistent: boolean;
  reason: string;
}

/**
 * Per shot: average sameFace over the frames; a boolean holds only if it holds
 * in every frame. Then:
 *   green  sameFace >= 8 and both booleans true
 *   amber  sameFace >= 6 and at most one boolean false
 *   red    otherwise
 * The reason shown is the one from the worst frame.
 */
export function scoreShot(frames: Verdict[]): ShotVerdict {
  if (frames.length === 0) throw new Error("scoreShot needs at least one frame");
  const sameFace = Math.round((frames.reduce((s, f) => s + f.sameFace, 0) / frames.length) * 10) / 10;
  const outfitMatches = frames.every((f) => f.outfitMatches);
  const settingConsistent = frames.every((f) => f.settingConsistent);
  const misses = Number(!outfitMatches) + Number(!settingConsistent);

  let score: ContinuityScore = "red";
  if (sameFace >= 8 && misses === 0) score = "green";
  else if (sameFace >= 6 && misses <= 1) score = "amber";

  const badness = (f: Verdict) => (10 - f.sameFace) + (f.outfitMatches ? 0 : 5) + (f.settingConsistent ? 0 : 5);
  const worst = [...frames].sort((a, b) => badness(b) - badness(a))[0]!;
  return { score, sameFace, outfitMatches, settingConsistent, reason: worst.reason };
}
