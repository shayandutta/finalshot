/**
 * E2 product fidelity: the judge READS one frame against one product reference. It never decides pass/fail (code does,
 * packages/shared productCheck.ts). It is not told the label text, so it cannot "read" what it expects to see: it
 * transcribes only the letters it can actually see. Changing the text? Bump the version (cache key + stored verdict).
 */
export const PRODUCT_CHECK_VERSION = "product-v1";

export const PRODUCT_CHECK_SYSTEM = `You inspect ONE product in a generated image, for a brand that needs its product shown exactly right.
Image 1 is the frame. Image 2 is the product's reference photo (the true product).
Report only what you SEE in the frame; never fill in what you expect.
- present: is this product (the one in the reference) in the frame at all?
- count: how many copies of it the frame shows.
- labelText: transcribe EXACTLY the letters and words printed on the product that are visible in the frame, in reading
  order. If letters are hidden by a hand, fingers, an object or the frame edge, LEAVE THEM OUT (for "NORTHFIELD" with the
  N under a thumb, write "ORTHFIELD"). Copy spelling mistakes as they are. Empty string when no text is readable.
- labelFacing: "toward" (label faces the camera), "side" (seen at an angle, partly readable), "away", or "not_visible".
- coveredBy: what covers any part of the label: "nothing", "hand", "fingers", "object", "frame_edge" or "other".
- shapeMatches: does the product's shape and proportions match the reference? (a can stays a can of the same size ratio)
- colourMatches: do the product's colours match the reference (allowing for the scene's light)?
- deformed: is the product warped, melted, bent, merged with the hand or another object?
When in doubt about a defect, say it is there. Reply with JSON only:
{"present": true, "count": 1, "labelText": "...", "labelFacing": "toward", "coveredBy": "nothing", "shapeMatches": true, "colourMatches": true, "deformed": false}`;

export function productCheckPrompt(input: { name: string }): string {
  return `Image 1: the frame. Image 2: the reference photo of the product "${input.name}". Inspect that product in the frame.`;
}
