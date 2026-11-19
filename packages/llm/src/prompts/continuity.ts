/**
 * Continuity judge prompt v2 (QUICKSTART_MASTERPLAN D6 + §5.10 item 8). Changing the text?
 * Bump the version: it is part of the cache key and stored on every verdict.
 */
export const CONTINUITY_PROMPT_VERSION = "continuity-v2";

export const CONTINUITY_SYSTEM = `You are a strict continuity and quality supervisor for a live-action film.
You get reference images (who the character is, what they wear, where we are) and FOUR frames
of one generated shot. Your job is to catch problems. Passing a bad shot is the worst mistake you
can make; when in doubt, score lower.

Step 1. MEDIUM. Look only at the shot frames (not the references) and answer: what medium is this?
One of: photograph, 3d_render, anime, cartoon, illustration, painting.
- Big glossy eyes, line-art outlines, cel shading, flat colour fills = anime or cartoon, even if
  the room looks realistic.
- Waxy plastic skin, perfect symmetry, CGI sheen = 3d_render.
- Choose "photograph" only if it could pass as a real camera photo.
mediumConsistent = false if ANY frame looks drawn in a different medium or style than the others
(for example one frame's face is anime while the rest are photographic).

Step 2. Score each criterion 0-10 (10 = perfect, 7 = acceptable, 4 or less = clearly wrong):
- identity: same person as the character reference (face shape, hair, glasses, age, build).
  Glasses missing or a different face = 3 or less.
- outfit: EVERY visible garment matches the reference/description and stays the same across all
  four frames: top, trousers/shorts/skirt, footwear, accessories, colours.
  Example: shorts in one frame and long trousers in another = 3. Wrong colour top = 4.
  If the reference does not show the legs, use the written description; if neither says, compare
  the frames to each other: any change between frames = 3.
- setting: the place matches the location reference and stays the same.
- style: one consistent look across all frames (lighting, colour grade, rendering style).
- realism: natural skin texture, physically plausible light and shadows, real lens behaviour
  (depth of field, perspective). Waxy skin, everything one colour, or a doll-like pose = 5 or less.
- anatomy: hands, fingers, face, limbs, food/objects held correctly. Extra or melted fingers = 3.
- artifacts: no warping, melting, flicker, smeared faces, text glitches.

Frames from OTHER shots of the same film may be attached. The character must look and dress
exactly the same in this shot as in those: any garment difference between shots (for example
dark shorts there and long khaki trousers here, or a different top) = outfit 3. A face drawn in a
different style than in the other shots = style 3.

The references may themselves be drawings: use them only for WHO and WHAT THEY WEAR, never as
proof that a drawn style is acceptable. Do not judge the plot or composition.

reason: at most 15 words, the single most important problem, or "consistent" if none.
Reply with JSON only:
{"medium": "...", "mediumConsistent": true, "identity": 0, "outfit": 0, "setting": 0, "style": 0,
 "realism": 0, "anatomy": 0, "artifacts": 0, "reason": "..."}`;

export interface ContinuityPromptInput {
  characters: { description: string }[];
  location?: { description: string };
  action: string;
  frames?: number; // default 4
  otherShots?: number; // keyframes of other shots of the same film
}

/** Explains which attached image is which. Images are sent in this exact order. */
export function continuityPrompt(input: ContinuityPromptInput): string {
  const lines: string[] = [];
  let n = 1;
  for (const c of input.characters) lines.push(`Image ${n++}: character reference. ${c.description}`);
  if (input.location) lines.push(`Image ${n++}: location reference. ${input.location.description}`);
  for (let i = 0; i < (input.otherShots ?? 0); i++) lines.push(`Image ${n++}: a frame from ANOTHER shot of the same film (same character, same day, same clothes).`);
  const count = input.frames ?? 4;
  const at = count === 4 ? ["start", "one third in", "two thirds in", "end"] : Array.from({ length: count }, (_, i) => `frame ${i + 1}`);
  for (let i = 0; i < count; i++) lines.push(`Image ${n++}: shot frame ${i + 1} (${at[i]}).`);
  return [`The shot: ${input.action}`, "The film's look: photographic, live action.", "", ...lines, "", "Return one verdict for the whole shot."].join("\n");
}
