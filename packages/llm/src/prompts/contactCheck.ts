import { z } from "zod";

/**
 * Action motion item 1 (docs/ACTION_MOTION_PLAN.md): the "did the hit land" vision check. It gets a few frames around
 * the motion judge's contact moment (apps/worker/src/continuity/motionJudge.ts: the flow peak near the planned point)
 * and says whether the planned contact visibly happens: the two things touch, nothing passes through the other, the
 * struck thing reacts. Video models often swing and miss, pass a fist through a body, or stop short with no reaction
 * (the research: contact physics is the weakest part of every benchmark).
 * The judge describes first, then answers (no yes on the plan's word alone); code decides what to do with it.
 * Wired (gap #6, 2026-11-26): apps/worker/src/continuity/contactJudge.ts calls it from the clip check on contact shots
 * only (free judge chain; never blocks). NOT run live yet. Changing the text?
 * Bump the version: it would be part of a cache key and a stored verdict.
 */
export const CONTACT_CHECK_VERSION = "contact-v1"; // v1: 3-5 frames around the flow peak; describe each, then contactMade / passesThrough / reaction

export const CONTACT_CHECK_SYSTEM = `You check ONE moment of a generated action video: the moment one thing should hit another.
You get a few frames in time order around that moment, and one line saying what should make contact.
Video models get contact wrong in typical ways: the strike stops short and never touches, the limb or object passes
THROUGH the other body or object, the two touch but the struck thing does not react at all, or the bodies merge where
they touch. Passing a missed hit as a hit is the worst mistake.

Step 1. Look at each frame ON ITS OWN and describe it in at most 20 words: where the striking thing is, where the
struck thing is, and whether they touch in this frame ("touching", "apart", "overlapping" when one is drawn inside
the other).
Step 2. Answer from your descriptions, not from the planned line:
- contactMade: in at least one frame, does the striking thing visibly TOUCH the struck thing? "yes", "no" (it stops
  short, swings past, or the frames never show both), or "unclear" (hidden, out of frame, too blurred to tell).
- passesThrough: does either one pass into or through the other, or do they merge where they meet? "yes" or "no".
- reaction: after the touch, does the struck thing react (moves, recoils, bends, flies, dust or water bursts)?
  "yes", "no", or "none" when there was no touch.
- contactFrame: the 1-based number of the first frame where they touch, or null.
When in doubt, "no" for contactMade. Each reason at most 20 words.
Reply with JSON only:
{"frames": [{"note": "..."}, ...one per frame], "contactMade": {"answer": "yes", "reason": "..."},
 "passesThrough": {"answer": "no", "reason": "..."}, "reaction": {"answer": "yes", "reason": "..."}, "contactFrame": 2}`;

/** The request: which image is which frame (seconds into the clip) and what should make contact. */
export function contactCheckPrompt(input: { what: string; frameSec: number[]; peakSec?: number }): string {
  const lines = input.frameSec.map((s, i) => `Image ${i + 1}: frame ${i + 1} at ${s.toFixed(2)} s${input.peakSec !== undefined && Math.abs(s - input.peakSec) < 1e-6 ? " (the motion peak)" : ""}.`);
  return [`${input.frameSec.length} frames of one clip, in time order. Give "frames" with exactly ${input.frameSec.length} entries, one per image.`,
    `What should make contact: ${input.what.trim().slice(0, 160)}.`, ...lines].join("\n");
}

const yn = z.object({ answer: z.enum(["yes", "no"]), reason: z.string() });
export const ContactCheckReplySchema = z.object({
  frames: z.array(z.object({ note: z.string() })).min(1),
  contactMade: z.object({ answer: z.enum(["yes", "no", "unclear"]), reason: z.string() }),
  passesThrough: yn,
  reaction: z.object({ answer: z.enum(["yes", "no", "none"]), reason: z.string() }),
  contactFrame: z.number().int().min(1).nullable(),
});
export type ContactCheckReply = z.infer<typeof ContactCheckReplySchema>;

/** What code makes of a reply: the hit landed only when they touch, nothing passes through, and the struck thing reacts. */
export interface ContactVerdict { landed: boolean; problem?: "missed" | "passes_through" | "no_reaction" | "unclear"; reason: string; contactFrame: number | null }

/**
 * Pure: parse a reply (JSON text or an object; a ```json fence is allowed) and decide. Throws on an invalid reply
 * (the caller records it raw in out/llm/replies/, CLAUDE.md). `frames` must have one entry per image sent.
 */
export function parseContactCheck(reply: unknown, framesSent: number): ContactVerdict {
  const raw = typeof reply === "string" ? JSON.parse(reply.trim().replace(/^```(?:json)?\s*|\s*```$/g, "")) : reply;
  const r = ContactCheckReplySchema.parse(raw);
  if (r.frames.length !== framesSent) throw new Error(`contact check: ${r.frames.length} frame notes for ${framesSent} frames`);
  const frame = r.contactFrame !== null && r.contactFrame <= framesSent ? r.contactFrame : null;
  if (r.passesThrough.answer === "yes") return { landed: false, problem: "passes_through", reason: r.passesThrough.reason, contactFrame: frame };
  if (r.contactMade.answer === "no") return { landed: false, problem: "missed", reason: r.contactMade.reason, contactFrame: null };
  if (r.contactMade.answer === "unclear") return { landed: false, problem: "unclear", reason: r.contactMade.reason, contactFrame: frame };
  if (r.reaction.answer !== "yes") return { landed: false, problem: "no_reaction", reason: r.reaction.reason, contactFrame: frame };
  return { landed: true, reason: r.contactMade.reason, contactFrame: frame };
}
