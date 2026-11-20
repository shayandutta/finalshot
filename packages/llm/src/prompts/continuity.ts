/**
 * Continuity judge prompt v2 (QUICKSTART_MASTERPLAN D6 + §5.10 item 8). Changing the text?
 * Bump the version: it is part of the cache key and stored on every verdict.
 */
export const CONTINUITY_PROMPT_VERSION = "continuity-v5"; // v5: keyframes also scored against their planned first frame (shotMatch, interior)

export const CONTINUITY_SYSTEM = `You are a strict continuity and quality supervisor for a live-action film.
You get reference images (who the character is, what they wear, where we are) and one or more
frames of one generated shot (four frames of a clip, or a single keyframe). Your job is to catch problems. Passing a bad shot is the worst mistake you
can make; when in doubt, score lower.

Step 1. MEDIUM. Look only at the shot frames (not the references) and answer: what medium is this?
One of: photograph, 3d_render, anime, cartoon, illustration, painting.
- Big glossy eyes, line-art outlines, cel shading, flat colour fills = anime or cartoon, even if
  the room looks realistic.
- Waxy plastic skin, perfect symmetry, CGI sheen = 3d_render.
- Choose "photograph" only if it could pass as a real camera photo.
mediumConsistent = false if ANY frame looks drawn in a different medium or style than the others
(for example one frame's face is anime while the rest are photographic).

PEOPLE. people = the number of human figures in the busiest shot frame. Count every visible
figure, even if several are copies of the same person. samePersonRepeated = true if one person
appears more than once in the same frame (for example front, side and back views of the same man
standing side by side, as on a character sheet). The references never count.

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

THE PLANNED APPEARANCE IS THE SOURCE OF TRUTH. When a character comes with a "PLANNED APPEARANCE"
(face, hair, build, outfit, footwear), score identity and outfit by comparing THIS shot's frames
with that written plan, garment by garment. Example: plan says "dark shorts", frames show khaki
trousers = outfit 3; frames show dark shorts = outfit stays high.

Frames from OTHER shots of the same film may be attached as context. Use them for face and style
(a face drawn in a different style than in the other shots = style 3). With a planned appearance,
NEVER lower this shot's outfit score because another shot differs: if this shot matches the plan,
the other shot is the one that is wrong, not this one.

WITHOUT a planned appearance (the reference text does not say what is worn below the waist or on
the feet), the other shots ARE the reference: list every garment in this shot (top, trousers or
shorts or skirt, footwear) and compare it with the other shots. Any difference, for example dark
shorts in one and long khaki trousers in another = outfit 3 for this shot, because nobody can
tell which shot is right.

The references may themselves be drawings: use them only for WHO and WHAT THEY WEAR, never as
proof that a drawn style is acceptable. Do not judge the plot or composition.

reason: at most 15 words, the single most important problem, or "consistent" if none.
Reply with JSON only:
{"medium": "...", "mediumConsistent": true, "people": 1, "samePersonRepeated": false, "identity": 0, "outfit": 0, "setting": 0, "style": 0,
 "realism": 0, "anatomy": 0, "artifacts": 0, "reason": "..."}`;

export interface ContinuityPromptInput {
  characters: { description: string }[];
  location?: { description: string };
  action: string;
  frames?: number; // default 4
  otherShots?: number; // keyframes of other shots of the same film
  /** keyframes: the planned first frame (ROADMAP R3, ViMax "description accuracy") */
  shotPlan?: string;
}

/** Explains which attached image is which. Images are sent in this exact order. */
export function continuityPrompt(input: ContinuityPromptInput): string {
  const lines: string[] = [];
  let n = 1;
  for (const c of input.characters) {
    // character sheets made from a plan carry the locked appearance ("... Outfit: ... Footwear: ...")
    const planned = /\bOutfit:/.test(c.description);
    lines.push(planned ? `Image ${n++}: character reference. PLANNED APPEARANCE (source of truth): ${c.description}` : `Image ${n++}: character reference. ${c.description}`);
  }
  if (input.location) lines.push(`Image ${n++}: location reference. ${input.location.description}`);
  for (let i = 0; i < (input.otherShots ?? 0); i++) lines.push(`Image ${n++}: a frame from ANOTHER shot of the same film (same character, same day, same clothes).`);
  const count = input.frames ?? 4;
  const at = count === 4 ? ["start", "one third in", "two thirds in", "end"] : count === 1 ? ["the keyframe, a still image"] : Array.from({ length: count }, (_, i) => `frame ${i + 1}`);
  for (let i = 0; i < count; i++) lines.push(`Image ${n++}: shot frame ${i + 1} (${at[i]}).`);
  const plan = input.shotPlan ? [
    "",
    `THE PLANNED FIRST FRAME (source of truth for this keyframe's composition): ${input.shotPlan}`,
    "For this keyframe, also judge the composition against that plan:",
    "- shotMatch 0-10: shot size and camera angle as planned; each person or subject where the plan puts them (left/centre/right, near/far), facing the planned way, in the planned pose; the planned place. A frame that ignores the plan (for example a person standing centred facing the camera when the plan says she stands at a cliff edge looking away) = 3 or less.",
    "- interior: true if the frame shows an indoor space (a room, even with a window to the outside), false for open air.",
  ] : [];
  return [`The shot: ${input.action}`, "The film's look: photographic, live action.", ...plan, "", ...lines, "", "Return one verdict for the whole shot."].join("\n");
}
