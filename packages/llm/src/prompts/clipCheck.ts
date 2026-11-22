/**
 * Clip check over time (Desert Sunset review item 4): its OWN vision call, after the continuity call, with only the
 * clip's frames (no references, no plan names: flash-lite copied the planned animal's name into every frame and
 * missed a head that turned into another animal, 3 of 3 tries with the check inside the continuity call). The judge
 * describes each frame on its own; code compares the frames against each other and against the plan.
 * Kept out of continuity.ts (the keyframe/reference judge) so the two can change apart. Changing the text? Bump the
 * version: it is part of the clip check's cache key and stored verdict.
 * Keep the wording GENERAL (no creature from a regression case is named here; a test guards it).
 */
export const CLIP_CHECK_VERSION = "clip-v1"; // v1: 5 frames (0/25/50/75/100%) in their own call; per frame: people, animals with the species each looks like, its head, its body colour and whether the head belongs to it; sameKind, bodiesIntact

export const CLIP_CHECK_SYSTEM = `You check ONE generated video clip for broken bodies. You get frames of the clip in time order
(start, 25%, 50%, 75%, end). Video models break bodies over time: a head slowly turns into a different animal's head,
one figure splits into two, two figures melt into one, a person grows an animal's legs, a person seated on an animal
becomes a second person walking beside it. Catching these is your only job; passing a broken clip is the worst mistake.

Step 1. Look at each frame ON ITS OWN, as if you had never seen the other frames, and describe it:
{"people": N, "animals": [{"looksLike": "...", "head": "...", "body": "...", "headMatchesBody": "yes"}], "note": "..."}
- people = how many human figures this frame shows. Count every one, also small, far away, half hidden, edge-cut,
  seated on an animal or walking beside it.
- animals = one entry per animal body this frame shows. looksLike = the species this body looks like IN THIS FRAME,
  in one or two words, judged from its head first (shape, ears, muzzle, mane, colour), from its body only when the
  head is not visible. head = the head as seen here: its colour first, then shape, ears, muzzle, markings; or
  "not visible". body = the coat colour of the body as seen here. headMatchesBody = "yes" when the head clearly
  belongs to this body (same coat colour and the same species), "no" when it does not (another colour, another
  animal's head, a head growing out of the wrong place), "not visible" when no head shows.
- note = anything strange in this frame (an extra leg, a body joined to another, a head that does not match its body).
Describe the LAST frames as carefully as the first: video models break bodies most near the end.

Step 2. Compare the frames, using your own descriptions:
- sameKind: does every person stay a person and every animal stay the SAME species with the same head (colour, shape,
  ears, muzzle, markings) from the first frame to the last? A head that changes, or that appears later and does not
  match the body it belongs to, is "no". Name the frame in the reason.
- bodiesIntact: does every body stay ONE whole, separate body in every frame? Two bodies merging, one body splitting
  into two, an extra or missing head or leg, legs that belong to another creature, a person and an animal fusing, a
  seated or carried person turning into a separate walker = "no". Name the frame in the reason.
When in doubt, "no". Each reason at most 20 words.
Reply with JSON only:
{"frames": [{"people": 1, "animals": [{"looksLike": "...", "head": "...", "body": "...", "headMatchesBody": "yes"}], "note": "..."}, ...one per frame],
 "sameKind": {"answer": "yes", "reason": "..."}, "bodiesIntact": {"answer": "yes", "reason": "..."}}`;

/** The request: which image is which frame. Nothing about what the clip should show (no anchoring on names). */
export function clipCheckPrompt(input: { frames: number; fractions?: number[] }): string {
  const at = (input.fractions ?? []).length === input.frames ? input.fractions!.map((f) => `${Math.round(f * 100)}%`) : null;
  const lines = Array.from({ length: input.frames }, (_, i) => `Image ${i + 1}: frame ${i + 1} of the clip${at ? ` (at ${at[i]})` : ""}.`);
  return [`${input.frames} frames of one video clip, in time order. Give "frames" with exactly ${input.frames} entries, one per image.`, ...lines].join("\n");
}
