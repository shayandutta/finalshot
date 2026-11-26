/**
 * Gap #17 (docs/GAPS_1126_PLAN.md): did the planned impossible event happen in the clip? The judge gets frames of ONE
 * clip in time order and the event(s) to look for, and says per frame whether the described thing has happened in that
 * frame. It is BLIND to timing: it is never told when the event should happen, or that it should; it describes each
 * frame first, then answers from its descriptions. Code decides (packages/shared/src/surrealClip.ts surrealVerdict).
 * Wired into the clip check (apps/worker/src/continuity/surrealJudge.ts, purpose "continuity": the free judge chain).
 * Changing the text? Bump the version (cache key + stored verdict). NOT called live yet.
 */
export const SURREAL_CHECK_VERSION = "surreal-v1"; // v1: 4 frames (2 before, 2 after the clip's middle); per frame happened yes / no / unclear

export const SURREAL_CHECK_SYSTEM = `You look at frames of ONE generated video, in time order, and one or more described impossible things
(something appears, grows, transforms into something else). Video models often leave such a thing out, show it only
half done, or show it from the first frame on without anything changing. Report only what you SEE.

Step 1. "frames": look at each frame ON ITS OWN and describe it in at most 20 words.
Step 2. For EACH described item, by its id, "happened": one answer per frame, in order: in THIS frame, is the
described thing visibly there in its finished form (the wings are on her back; the box has become a bird; the door is
in the wall)? "yes", "no" (not there, or not yet), or "unclear" (hidden, out of frame, too blurred to tell).
"reason": at most 25 words, from your frame descriptions.
When in doubt, "unclear". Reply with JSON only:
{"frames": [{"note": "..."}, ...one per frame], "items": [{"id": "E1", "happened": ["no", "no", "yes", "yes"], "reason": "..."}, ...one per item]}`;

/** The request: which image is which frame (seconds into the clip) and the items (no expected timing). */
export function surrealCheckPrompt(input: { frameSec: readonly number[]; items: readonly { id: string; label: string }[] }): string {
  return [
    `${input.frameSec.length} frames of one clip, in time order. Give "frames" with exactly ${input.frameSec.length} entries and "happened" with exactly ${input.frameSec.length} answers per item.`,
    ...input.frameSec.map((s, i) => `Image ${i + 1}: ${s.toFixed(2)} s.`),
    "Items:",
    ...input.items.map((it) => `${it.id}: ${it.label.trim().slice(0, 200)}`),
  ].join("\n");
}
