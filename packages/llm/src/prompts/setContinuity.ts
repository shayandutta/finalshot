/**
 * Gap #8 (docs/GAPS_1126_PLAN.md): the set-continuity judge. It gets the earlier keyframe(s) of one set and the new
 * keyframe, and a list of things to look at (props by name and place, signs by place, the set dressing, the light,
 * a person's clothes). It is BLIND: it is never told the sign words or what the plan expects; it describes, reads and
 * compares. Code decides (packages/shared/src/setContinuity.ts setContinuityProblems). Wired into the keyframe gate
 * (apps/worker/src/generation/setContinuityGate.ts, purpose "continuity"). Changing the text? Bump the version (cache
 * key + stored verdict). NOT called live yet.
 */
export const SET_CONTINUITY_VERSION = "setcontinuity-v1"; // v1: earlier image(s) then the new one; per item visible / spot in view / words / same

export const SET_CONTINUITY_SYSTEM = `You compare images of ONE film set. The first image(s) are EARLIER shots of the set; the LAST image is a
NEW shot of the same set, usually from another angle or size, so things move in the frame, get bigger or smaller, or go
out of view. That is normal. You look for something else: a thing in the set itself that is gone, moved to another
spot, or changed (another colour, shape, size, other words), or light that comes from another side or another time of
day. Image models often drop or swap props and rewrite signs between angles. Report only what you SEE.

Step 1. "images": one short note per image (at most 25 words): what part of the set it shows.
Step 2. For EACH item in the list, by its id:
- earlierVisible: for each earlier image in order, is the item visible in it? "yes", "no", "unclear".
- nowVisible: is it visible in the new (last) image?
- spotInView: in the new image, is the place where the item stands in the earlier image(s) in view (not cropped out,
  not hidden behind a person or an object)? "yes", "no", "unclear".
- wordsEarlier / wordsNow: for signs and writing only: transcribe EXACTLY the letters you can read in the earlier
  image(s) and in the new image; leave out hidden or blurred letters, never fill in a word you expect; "" if unreadable.
- same: compared with the earlier image(s), is the item the same (same object, colour, shape, place in the set; the
  same words; for light: the same side, colour and time of day; for clothes: the same garments worn the same way)?
  "yes", "no", or "unclear" (not visible in both, too small or blurred to tell).
- differs: when "no", what differs, at most 20 words; else "".
When in doubt, "unclear". Reply with JSON only:
{"images": [{"note": "..."}, ...one per image], "items": [{"id": "P1", "earlierVisible": ["yes"], "nowVisible": "yes",
 "spotInView": "yes", "wordsEarlier": "", "wordsNow": "", "same": "yes", "differs": ""}, ...one per item]}`;

/** The request: which image is which, and the items to look at (labels only: no expected words, no expected answer). */
export function setContinuityPrompt(input: { earlier: number; items: readonly { id: string; label: string }[] }): string {
  const n = input.earlier;
  return [
    `${n + 1} images. ${n === 1 ? "Image 1 is the earlier shot" : `Images 1-${n} are earlier shots`} of the set; image ${n + 1} is the new shot.`,
    `Give "images" with exactly ${n + 1} entries and "earlierVisible" with exactly ${n} ${n === 1 ? "entry" : "entries"} per item.`,
    "Items:",
    ...input.items.map((it) => `${it.id}: ${it.label.trim().slice(0, 200)}`),
  ].join("\n");
}
