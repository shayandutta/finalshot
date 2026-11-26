/**
 * Ads gap #8: the read-back judge for planned in-picture text. Like E2's product check it only READS the frame and is
 * never told the expected words (so it cannot "read" what it expects); code compares (textProblems in
 * packages/shared/src/inPictureText.ts, labelMatch / editDistance). Wired into the keyframe gate (apps/worker/src/generation/textGate.ts, purpose "text_read", minimal thinking). Changing the text? Bump.
 */
// v2 (gap #12, 2026-11-26): each item also gives its box, so a line that stays wrong after the redraws can be
// composited in its own place (apps/worker/src/generation/textFallback.ts). The reading itself is unchanged.
export const TEXT_READ_VERSION = "textread-v2";

export const TEXT_READ_SYSTEM = `You read the writing in ONE generated image.
Transcribe EXACTLY every piece of writing you can see (signs, labels, screens, titles, posters), each as one item, in
reading order. Copy spelling mistakes as they are. If letters are hidden (by a hand, an object, the frame edge) or too
blurred to read, LEAVE THEM OUT: never fill in a word you expect. "where": what the writing is on ("a shop sign", "a box
label", "a phone screen"). "box": where the writing sits, [ymin, xmin, ymax, xmax] on a 0-1000 scale of the image
(the tight box around the letters). No items when nothing is readable. Reply with JSON only:
{"items": [{"text": "...", "where": "...", "box": [ymin, xmin, ymax, xmax]}]}`;

export function textReadPrompt(places: readonly string[]): string {
  return `Image 1: the frame. Read every piece of writing in it${places.length ? ` (look closely at any ${places.join(", ")})` : ""}.`;
}
