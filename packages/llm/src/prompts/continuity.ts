/**
 * Continuity judge prompt v2 (QUICKSTART_MASTERPLAN D6 + §5.10 item 8). Changing the text?
 * Bump the version: it is part of the cache key and stored on every verdict.
 */
export const CONTINUITY_PROMPT_VERSION = "continuity-v25"; // v25 (portal film, 2026-11-23): ANCHOR LOCK: after a world swap the anchor object and the person keep the ANCHOR SHOT's position in the frame, size, pose and clothes; only the world around them changes -> "anchorLock" (soft first try, hard after); v24 (batch 3, B3 identity lock): IDENTITY LOCK: each main person vs ALL their character reference images (front + profile): face shape, hair, apparent age, build, wardrobe -> "identityDrift" none / slight / different (different = hard: redo / retake); v23 (batch 2, E): declared SURREAL ELEMENTS are allowed (never an unplanned animal or a placeTruth "no"), answer "surreal" (present + physically lit: shadow, scene light, haze); an undeclared impossible element is placeTruth "no"; v22 (batch 2, F): BACKGROUND EXTRAS of a place (a consistent background cast) are allowed and never the main people; v21 (batch 2): background people that react to the main person (turn heads, step aside) are planned, gaze is judged on the main people; v20 (batch 2, A2): a place with everyday life: background people and vehicles are expected, only the main people are counted, a copy of a main person still fails; v19 (Shayan 2026-11-23): handHold (a held prop is visibly gripped by a hand), wardrobeState (hood up/down, glasses on/off, sleeves, coat open/closed); v18 (Part 2): subjectHeightPct (small in the frame <= 20%), startState (the keyframe shows the action's START), hero objects' colour, production equipment in frame (hard), interiors dressed (an empty/derelict room fails placeTruth unless planned); v17 (Lantern, Part A2/A3): placeTruth (this shot's own place) and lightTruth (its planned time and light), both hard; v16 (Desert Sunset): references count animals + heads/bodies/legs of their person or animal + backdrop; keyframes get a separate no-plan body count (COUNT_SYSTEM, count-v1); v15: gaze judged from the image (camera-facing face + centred pupils = eye contact, whatever the plan says); v14: gaze looks at the pupils (any eye contact with the lens = no), hero objects counted, onePlace on wide keyframes (the ground under the place), sameLight names time of day, direction and colour temperature // v13: lens (wide-angle distortion / low-angle close face) // v12: onePlace looks at the foreground ground // v11: onePlace for location plates (one coherent place, one terrain) // v10: samePerson and sameLight vs the previous shot; an accessory out of frame is not missing // v9: gaze (nobody looks into the camera unless asked), props keep their state // v8: framing vs the previous shot, emotion, surface; crowds // v6: yes/no checks with reasons (no 0-10 scores); keyframes judged against their planned first frame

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
When the plan says the place has everyday life in the background (passers-by, commuters, shoppers, traffic),
those background people and vehicles are expected and correct: they are not copies and never the main people.
samePersonRepeated is about a MAIN person (the planned characters) appearing more than once.

OBJECTS. When HERO OBJECTS TO COUNT are listed, the shot plans exactly ONE of each. Give one entry per item:
{"item": "<its name only>", "count": N, "reason": "..."}, N = how many separate copies of that object the shot
frame shows. Count every copy, even one cut by the frame edge or half hidden (two identical objects side by side = 2;
one whole object and a second copy cut by the frame edge = 2). The references never count. Add "colour": "yes" when
the object in the frame has the colour its description names, "no" when it is another colour (a blue umbrella for
a red one), "n/a" when it is not in the frame or no colour is named.

SUBJECT SIZE. When asked for "subjectHeightPct": how tall the main subject (the planned person, animal or object)
is in the shot frame, as a whole-number percentage of the frame's height (from the top of the head to the feet, or
the object's top to its bottom; a figure filling half the frame's height = 50). Measure what you see.

ANIMALS. When COUNT THE ANIMALS is asked, animals = how many animals (any living creature that is not a person:
mammals, birds, reptiles, fish, insects) the busiest shot frame shows, each separate animal once, including small
or distant ones and one a person rides or leads. Look only at the shot frame; the references and the previous
shot never count. Count what you see, never what the plan says: an animal the plan does not mention still counts,
and a planned animal that is not there is 0.

BODIES TO COUNT. When BODIES TO COUNT are listed, the shot plans exactly ONE of each. Give one entry per item:
{"item": "<its name only>", "count": N, "heads": H, "bodies": B, "legs": L, "expectedLegs": E, "whole": true,
"reason": "..."}. The general rule for a person or an animal: count its heads, legs and bodies.
- count = how many separate copies of it the shot frame shows (0 when it is not there).
- heads = the heads attached to it. Look at BOTH ends of the body and follow every neck to its end: each neck
  that ends in a head is one more head, wherever it points (a head where the tail should be is a second head).
  bodies = its torsos (two torsos joined together = 2).
- legs = the legs you can see attached to it, plus a leg clearly hidden behind another leg.
  expectedLegs = how many legs a healthy one of its kind has.
- whole = the whole body is inside the frame and not hidden by anything.
- With more than one copy, count the copy with the most heads, bodies or legs.
Image models often make a realistic body with an extra head, an extra neck, an extra or missing leg, or two
bodies fused into one. That is the defect to catch: count what the shot frame shows, never what a healthy one
should have, and a reference image with the same defect does not make it right. Count from the shot frame, never
from the plan. Start the reason with where each head is in the frame, then the counts.

Step 2. Answer each check "yes", "no" or "n/a", each with a one-line reason (at most 15 words)
that names what you see. "no" only when you can point to the problem; when in doubt, "no".
- photograph: could this pass as a real camera photo (natural skin, real light, real lens)?
- peopleCount: does the frame show exactly the PLANNED NUMBER OF PEOPLE given below, each once? "n/a" when no number is given.
- cameraSize: is the shot size (wide / medium / close / over the shoulder) and camera angle the
  planned one? "n/a" when no plan is given.
- pose: do each person's pose and facing (towards the camera, side-on, seen from behind) match the
  plan? "n/a" when no plan is given.
- action: is the pose the FIRST MOMENT OF THE PLANNED ACTION (mid-step for a climb, a piece of food
  on its way to the mouth for eating)? A plain stand or a different action is "no". "n/a" when no
  plan or action is given.
- setting: is it the planned place, indoors or outdoors as planned, the same in every frame?
- identity: is each person the same as their reference (face, hair, glasses, age, build)?
  "n/a" when there is no reference.
- outfit: does every visible garment match the reference and the planned appearance, the same in
  every frame (top, trousers or shorts, footwear, colours)? "n/a" when there is nothing to compare.
- anatomy: are hands, fingers, faces, limbs and held objects correct, with no warping, melting,
  smears or text glitches?
Only when the plan below asks for them (otherwise leave them out):
- framing: is the shot frame framed DIFFERENTLY from the PREVIOUS SHOT image (a different shot size or
  camera angle)? Nearly the same view of the same subject is "no".
- emotion: does the face clearly show the PLANNED EMOTION? A neutral face is "no".
- surface: is the place and the surface the subject stands or moves on what the plan says ("on the
  water" needs open water, not a pier, beach or ground)?
- gaze: is the GAZE as planned? Look at the PUPILS of every visible face. Unless the plan says the person
  looks into the camera, "no" when anyone's pupils point at the viewer: eye contact with the camera, even a
  slight or relaxed one, a calm stare into the lens, or a smile at the camera. A face turned towards the
  camera ("front angle", "facing camera") must still look PAST the lens. "yes" only when the eyes clearly
  look off the lens: at the action, the place, the horizon to one side, up, down or at each other.
  Judge the pupils from the IMAGE, never from the plan or the caption: a face turned to the camera whose
  pupils sit in the MIDDLE of both eye openings is looking into the lens ("no"), whatever the plan says the
  person is looking at. Looking at something else needs the pupils off-centre (towards a corner, up or down)
  or the head turned away. Start the gaze "reason" with where the pupils sit in the eye openings ("pupils
  centred", "pupils towards the left corners", "pupils up", "eyes closed") and how the face is turned, then answer.
  Pupils centred in a face that shows both eyes = "no", even when the head is turned slightly: a small head
  turn does not move the look off the lens; only off-centre pupils or a face in profile do.
- props: do the objects show the STATE THEY ARE IN BY NOW (eaten food stays eaten, a torn letter stays
  torn, a poured glass stays poured)? An object back in its earlier state is "no".
- samePerson: is the main person the SAME PERSON as in the PREVIOUS SHOT image (same face shape, age,
  features, hair)? A different face, even in the same clothes, is "no". "n/a" when either has nobody.
COMPOSITION (only when asked: "composition"): {"subject": "left"|"centre"|"right"|"none" (the main subject's third),
"facing": "left"|"right"|"camera"|"away"|"none" (which way it faces in the frame), "size": "wide"|"medium"|"close",
"height": "low"|"eye"|"high" (the camera height)}. Describe what the image shows, not the plan.
- surreal: for each element under SURREAL ELEMENTS (declared by the plan, so they are CORRECT even when impossible),
  is it in the frame AND physically part of the scene: it casts a shadow where the light says it should, it is lit by
  the scene's own light from the same direction (a rim of light from the sun), it is softened by haze with its distance,
  with photoreal texture? Missing, pasted-on, unlit, without a shadow or drawn-looking is "no". Name in the reason
  where its shadow and its light are.
- placeTruth: is the frame set in THIS SHOT'S PLACE as described under THIS SHOT'S PLACE? A declared SURREAL ELEMENT
  never makes placeTruth "no"; an impossible element the plan does NOT declare (a giant animal in the sky, a floating
  building, an object at an impossible scale) is "no". A different kind of
  place (water where the place is rock or a cliff, a garden where it is the front of a building, a forest where it
  is open ground) is "no", even when it looks like another shot of the film.
- lightTruth: does the light match THIS SHOT'S PLANNED TIME AND LIGHT? Daylight or a bright sky for a dusk, blue
  hour or night shot, a warm low sun for an overcast or blue-dusk shot, or a light source the plan does not have
  is "no". Name the time of day you see in the reason.
- onePlace: is this ONE coherent place with ONE terrain that matches the setting described, INCLUDING THE
  GROUND IN THE FOREGROUND? Look at the ground nearest the camera (the bottom of the frame) and name it in
  the reason: the described terrain must fill it; a road, a car park, a lookout platform, a flat paved or
  gravel area, a flat slab, an ice sheet, a frozen lake, a salt flat or any smooth ground under a "rocky",
  "jagged" or "shale" place is "no" (a rocky ridge behind a flat foreground is "no"). A second place or
  another setting is "no".
- lens: does a close or medium shot of a person look shot on a NATURAL portrait lens (50-85 mm, from a
  normal distance)? A face that looks stretched or bulging (big nose and forehead, small ears, a
  fisheye curve), a camera inches from the face, or a close face seen from far below is "no".
- sameLight: is it the SAME LIGHT as the PREVIOUS SHOT image, taken minutes earlier in the same place? Compare
  the time of day (night, blue hour, sunrise, day, sunset), where the light comes from, and its colour
  temperature (cool blue, neutral, warm golden). Any of them changing is "no": blue dusk then bright day, a
  pale cool sky then a warm golden sun on the face, a flash where the previous shot had none.
- startState: does the image show THE START STATE given under THE START STATE (the first instant, BEFORE the action
  happens)? An object already in its later state (an umbrella already open when the start says closed, a candle
  already lit when it starts unlit), or the action already done, is "no". Two copies of the object, one in each
  state, is "no".
- equipment: is the frame free of FILM PRODUCTION EQUIPMENT? A tripod, light stand, softbox, umbrella reflector,
  boom microphone, camera rig, slate, cables or crew visible anywhere in the frame is "no" (a prop umbrella the plan
  names is not equipment).
- handHold: for each object under HELD OBJECTS, does a HAND visibly hold it (fingers on its handle or body)? An object
  floating in the air, resting on nothing, or "held" while both of the person's hands hang down or do something
  else is "no". Name in the reason where each hand is.
- wardrobeState: does each person show the WARDROBE STATE listed under WARDROBE STATE (hood up or down, glasses on
  or off, sleeves rolled or down, coat open or closed)? A hood down when it should be up, glasses missing when they
  should be on, a closed coat that should be open, is "no". A part of the body out of frame is "yes".
- anchorLock: compare with the ANCHOR SHOT image (the shot before, in another world). Do the things listed under ANCHOR
  LOCK keep EXACTLY the same position in the frame, the same size, the same pose and the same clothes as in the ANCHOR
  SHOT? Only the world around them (the place, its light, its life) is meant to change. An anchor moved to another part
  of the frame, clearly bigger or smaller, turned another way (unless ANCHOR LOCK says they turned), an object of another
  colour or shape, or a person in another pose or other clothes is "no". Name in the reason what moved.
- backdrop: is the background PLAIN (an empty studio backdrop, perhaps with a simple floor) with nothing else in
  the frame: no other person, animal, object or scenery? A second subject or a busy scene is "no".
interior: true if the frames show an indoor space (a room, even with a window to the outside).
accessories: when ACCESSORIES TO CHECK are listed, one entry per item: {"item": "...", "answer":
"yes" if it is clearly visible on that person, or if the shot's framing leaves that part of the body out
of frame (gloves in a face close-up), else "no", "reason": "..."}.

THE PLANNED APPEARANCE IS THE SOURCE OF TRUTH. When a character comes with a "PLANNED APPEARANCE"
(face, hair, build, outfit, footwear), answer identity and outfit by comparing THIS shot's frames
with that written plan, garment by garment.

Frames from OTHER shots of the same film may be attached as context. Use them for face and style.
With a planned appearance, never answer outfit "no" for this shot because another shot differs:
if this shot matches the plan, the other shot is the one that is wrong.

WITHOUT a planned appearance (the reference text does not say what is worn below the waist or on
the feet), the other shots ARE the reference: list every garment in this shot and compare it with
the other shots. Any difference (dark shorts in one, long khaki trousers in another) = outfit "no".

IDENTITY LOCK (only when IDENTITY LOCK is listed below): one "identityDrift" entry per listed person, in the listed
order. Compare the person in THIS shot's frames with ALL of their character reference images (front and profile
views): face shape, nose, eyes, eyebrows, hair (colour, length, style, hairline), apparent age, build and wardrobe.
Ignore expression, lighting, camera angle and motion blur. drift = "none" (clearly the same person), "slight" (the same
person, but one feature has drifted: hair a little longer, a few years older or younger, a softer jaw), "different" (a
stranger: you would not cast them as the same person, or the face changes into someone else between frames). The
reason names the feature that differs. A person whose face is not visible (seen from behind, too small) is "none".

The references may themselves be drawings: use them only for WHO and WHAT THEY WEAR, never as
proof that a drawn style is acceptable.

reason (overall): at most 15 words, the single most important problem, or "consistent" if none.
Reply with JSON only:
{"medium": "...", "mediumConsistent": true, "people": 1, "animals": 0 (when COUNT THE ANIMALS is asked), "samePersonRepeated": false, "interior": false,
 "objects": [{"item": "...", "count": 1, "colour": "yes", "reason": "..."}] (only when HERO OBJECTS TO COUNT are listed),
 "subjectHeightPct": 15 (only when asked),
 "creatures": [{"item": "...", "count": 1, "heads": 1, "bodies": 1, "legs": 2, "expectedLegs": 2, "whole": true, "reason": "..."}] (only when BODIES TO COUNT are listed),
 "identityDrift": [{"item": "...", "drift": "none", "reason": "..."}] (only when IDENTITY LOCK is listed),
 "checks": {"photograph": {"answer": "yes", "reason": "..."}, "peopleCount": {...}, "cameraSize": {...},
 "action": {...}, "setting": {...}, "identity": {...}, "outfit": {...}, "anatomy": {...}}, "reason": "..."}`;

export interface ContinuityPromptInput {
  characters: { description: string }[];
  /** v24 (B3): main people compared with their character sheets (answer "identityDrift") */
  identityLock?: string[];
  location?: { description: string };
  action: string;
  frames?: number; // default 4
  otherShots?: number; // keyframes of other shots of the same film
  /** keyframes: the planned first frame (ROADMAP R3, ViMax "description accuracy") */
  shotPlan?: string;
  /** how many people the shot plans (peopleCount) */
  plannedPeople?: number;
  /** the place is planned indoors (true) / outdoors (false) */
  interior?: boolean;
  /** named accessories to check, "Name: item" */
  accessories?: string[];
  /** a frame of the previous shot is attached (framing check) */
  previousShot?: boolean;
  /** the user's emotion words the face must show */
  emotion?: string;
  /** what the place/surface must be (location plates: the shots planned there) */
  surface?: string;
  /** location plates: the setting, as one coherent place and terrain (answer "onePlace") */
  place?: string;
  /** Part A2: this shot's own place (its setting + its location), answer "placeTruth" */
  placeTruth?: string;
  /** Part A4: describe the composition (answer "composition") */
  composition?: boolean;
  /** Part A3: this shot's planned time and light, answer "lightTruth" */
  lightTruth?: string;
  /** close/medium shots of people: ask "lens" (wide-angle distortion / low-angle close face) */
  lens?: boolean;
  /** the planned gaze ("nobody looks into the camera" / "looks into the camera") */
  gaze?: string;
  /** what earlier shots at this place left behind (props keep that state) */
  priorState?: string;
  /** hero objects the shot plans, one of each ("Red Door: a freestanding crimson door"): the judge counts them */
  objects?: string[];
  /** bystanders belong in the place: count only the planned main people */
  crowd?: boolean;
  /** A2: the place's everyday life (what moves in its background): background people and vehicles are expected */
  life?: string;
  /** batch 2: the background people react to the main person moving through them (allowed) */
  reacts?: boolean;
  /** E: declared surreal elements ("element: behaviour (scale)"): allowed; answer "surreal" (present + physically lit) */
  surreal?: string[];
  /** F: the place's ensemble extras (a consistent background cast): allowed, never main people */
  extras?: string[];
  /** v16: how many animals the plan has in this frame (answer "animals": every animal seen) */
  animalsPlanned?: number;
  /** v16: people/animals planned once each whose heads, bodies and legs are counted ("Name: description") */
  creatures?: string[];
  /** v16: reference sheets: the background must be plain (answer "backdrop") */
  backdrop?: boolean;
  /** pairs: image numbering starts here (the second shot's images follow the first shot's) */
  startAt?: number;
  /** v18: the subject is planned small: answer "subjectHeightPct" */
  subjectScale?: boolean;
  /** v18: the state at the first instant the keyframe must show (answer "startState") */
  startState?: string;
  /** v18: shot keyframes: answer "equipment" (no tripod, light stand, softbox, boom mic, camera rig in frame) */
  equipment?: boolean;
  /** v19: objects a person holds at this instant: answer "handHold" (a hand visibly holds each) */
  heldObjects?: string[];
  /** v19: each person's wardrobe state ("Mira: hood up, glasses on"): answer "wardrobeState" */
  wardrobeState?: string[];
  /** v25 (portal film): the anchor shot's image is attached (the shot before a world swap) */
  anchorShot?: boolean;
  /** v25: what keeps the anchor shot's position, size, pose and clothes: answer "anchorLock" */
  anchorLock?: string;
}

/** Explains which attached image is which. Images are sent in this exact order. */
export function continuityPrompt(input: ContinuityPromptInput): string {
  const lines: string[] = [];
  let n = input.startAt ?? 1;
  for (const c of input.characters) {
    // character sheets made from a plan carry the locked appearance ("... Outfit: ... Footwear: ...")
    const planned = /\bOutfit:/.test(c.description);
    lines.push(planned ? `Image ${n++}: character reference. PLANNED APPEARANCE (source of truth): ${c.description}` : `Image ${n++}: character reference. ${c.description}`);
  }
  if (input.location) lines.push(`Image ${n++}: location reference. ${input.location.description}`);
  for (let i = 0; i < (input.otherShots ?? 0); i++) lines.push(`Image ${n++}: a frame from ANOTHER shot of the same film (same character, same day, same clothes).`);
  if (input.previousShot) lines.push(`Image ${n++}: the PREVIOUS SHOT (for the framing, samePerson and sameLight checks only).`);
  if (input.anchorShot) lines.push(`Image ${n++}: the ANCHOR SHOT (the shot before, in another world; for the anchorLock check only).`);
  const count = input.frames ?? 4;
  const at = count === 4 ? ["start", "one third in", "two thirds in", "end"] : count === 1 ? ["the keyframe, a still image"] : Array.from({ length: count }, (_, i) => `frame ${i + 1}`);
  for (let i = 0; i < count; i++) lines.push(`Image ${n++}: shot frame ${i + 1} (${at[i]}).`);
  const plan = [
    ...(input.shotPlan ? [`THE PLANNED FIRST FRAME (source of truth for size, angle, placement, facing and pose): ${input.shotPlan}`] : []),
    ...(input.plannedPeople !== undefined ? [input.crowd ? `PLANNED NUMBER OF MAIN PEOPLE: ${input.plannedPeople}. ${input.life ? `This place has everyday life in the background (${input.life}): background people and vehicles are expected.` : "Bystanders in the background belong to this place:"} peopleCount counts only the main people (the planned characters), never the background people. A second copy of a main person (the same face, hair and outfit) is still samePersonRepeated.` : `PLANNED NUMBER OF PEOPLE: ${input.plannedPeople}`] : []),
    ...(input.surreal?.length ? [`SURREAL ELEMENTS (declared by the plan: they are correct and never an unplanned animal, object or place; answer "surreal"): ${input.surreal.join("; ")}`] : []),
    ...(input.extras?.length ? [`BACKGROUND EXTRAS of this place (planned, allowed; never main people, never counted in peopleCount, never samePersonRepeated): ${input.extras.join("; ")}`] : []),
    ...(input.reacts ? ["BACKGROUND PEOPLE REACT as planned: the main person moves through the place's people and traffic, and background people react (turn their heads toward the main person, step aside, a cyclist swerves, a car brakes). That is correct: they are never main people, never count in peopleCount, and the gaze check is about the main people only."] : []),
    ...(input.emotion ? [`PLANNED EMOTION (answer "emotion"): ${input.emotion}`] : []),
    ...(input.surface ? [`PLACE AND SURFACE (answer "surface"): ${input.surface}`] : []),
    ...(input.place ? [`THE SETTING, ONE PLACE AND ONE TERRAIN (answer "onePlace"): ${input.place}`] : []),
    ...(input.placeTruth ? [`THIS SHOT'S PLACE (answer "placeTruth"): ${input.placeTruth}`] : []),
    ...(input.composition ? ['Answer "composition" for this frame.'] : []),
    ...(input.lightTruth ? [`THIS SHOT'S PLANNED TIME AND LIGHT (answer "lightTruth"): ${input.lightTruth}`] : []),
    ...(input.lens ? ["A close or medium shot of a person: answer \"lens\" (natural portrait lens, no wide-angle distortion)."] : []),
    ...(input.gaze ? [`PLANNED GAZE (answer "gaze"): ${input.gaze}`] : []),
    ...(input.priorState ? [`EARLIER IN THIS SCENE (answer "props": objects keep this state): ${input.priorState}`] : []),
    ...(input.previousShot ? ["Answer \"framing\", \"samePerson\" and \"sameLight\" against the PREVIOUS SHOT image."] : []),
    ...(input.interior !== undefined ? [`The place is planned ${input.interior ? "INDOORS" : "OUTDOORS, in the open air"}.`] : []),
    ...(input.accessories?.length ? [`ACCESSORIES TO CHECK: ${input.accessories.join("; ")}`] : []),
    ...(input.objects?.length ? [`HERO OBJECTS TO COUNT (one of each is planned; answer "objects"): ${input.objects.join("; ")}`] : []),
    // the planned number is NOT printed (it anchored the count: an empty plan's animal was counted 0); the gate compares
    ...(input.animalsPlanned !== undefined ? ["COUNT THE ANIMALS (answer \"animals\"): every animal the shot frame shows, planned or not."] : []),
    ...(input.creatures?.length ? [`BODIES TO COUNT (one of each is planned; answer "creatures"): ${input.creatures.join("; ")}`] : []),
    ...(input.backdrop ? ["A reference photo: answer \"backdrop\" (a plain background, nothing else in the frame)."] : []),
    ...(input.subjectScale ? ["The subject is planned SMALL in the frame: answer \"subjectHeightPct\"."] : []),
    ...(input.startState ? [`THE START STATE (answer "startState"): ${input.startState}`] : []),
    ...(input.equipment ? ["Answer \"equipment\" (no film production equipment in the frame)."] : []),
    ...(input.heldObjects?.length ? [`HELD OBJECTS (answer "handHold": a hand visibly holds each): ${input.heldObjects.join("; ")}`] : []),
    ...(input.wardrobeState?.length ? [`WARDROBE STATE (answer "wardrobeState"): ${input.wardrobeState.join("; ")}`] : []),
    ...(input.anchorLock ? [`ANCHOR LOCK (answer "anchorLock" against the ANCHOR SHOT image): ${input.anchorLock}`] : []),
    ...(input.identityLock?.length ? [`IDENTITY LOCK (answer "identityDrift", one entry each, against their character reference images): ${input.identityLock.join("; ")}`] : []),
  ];
  return [`The shot: ${input.action}`, "The film's look: photographic, live action.", ...plan, "", ...lines, "", "Return one verdict for the whole shot."].join("\n");
}

/**
 * Judge v16 body count (Desert Sunset item 3): ONE image, NO plan. The big judge, given the plan, counted what
 * the plan said (an empty landscape's animal = 0, a two-headed animal "carrying the rider" = 1 head, flash-lite
 * 2026-11-22), so keyframes get their animals counted by a separate call that never sees the plan; the gate
 * compares the counts with the plan. Bump the version when the text changes.
 */
export const COUNT_PROMPT_VERSION = "count-v1";
export const COUNT_SYSTEM = `You count the living bodies in ONE photograph, for a film's quality check. You get no
story and no plan: report only what the image shows. Image models often make a realistic body with an extra
head, an extra neck, an extra or missing leg, or two bodies fused into one: that is what you must catch.
- people = every human figure, each copy counts.
- animals = one entry per separate animal (any living creature that is not a person: mammals, birds, reptiles,
  fish, insects), including small, distant or partly hidden ones and one a person rides or leads.
The general rule for an animal: count its heads, legs and bodies.
  - heads = the heads attached to it. Look at BOTH ends of the body and follow every neck to its end: each neck
    that ends in a head is one more head, wherever it points (a head where the tail should be is a second head).
  - bodies = its torsos (two torsos joined together = 2).
  - legs = the legs you can see attached to it, plus a leg clearly hidden behind another leg;
    expectedLegs = how many legs a healthy one of its kind has.
  - whole = the whole body is inside the frame and not hidden by anything.
  - reason: first where each head is in the frame, then the counts (at most 25 words).
Reply with JSON only:
{"people": 0, "animals": [{"kind": "<what animal>", "heads": 1, "bodies": 1, "legs": 4, "expectedLegs": 4, "whole": true, "reason": "..."}]}
("animals": [] when there is none).`;
export const countPrompt = () => "Image 1: the photograph. Count the people and every animal, with each animal's heads, bodies and legs.";

/**
 * Best-of-N, pairwise (adapted from ViMax's BestImageSelector, MIT; see THIRD_PARTY_NOTICES.md):
 * two candidate keyframes for one shot, the plan, the references; which one matches better?
 */
export const PICK_SYSTEM = `You compare two candidate keyframes for one shot of a live-action film and pick the one that better
matches the shot plan. Judge, in this order:
1. Description accuracy: shot size, camera angle, where each person or subject is in the frame,
   which way they face, their pose, the place, as the plan says.
2. Consistency with the references: the same people (face, hair, clothes) and the same place.
3. Spatial sense: positions and perspective that make physical sense.
Prefer a frame without borders, black edges or extra framing. Reply with JSON only:
{"pick": "A" | "B", "reason": "at most 15 words: why"}`;

export function pickPrompt(input: { shotPlan: string; references: number }): string {
  const lines = [`THE SHOT PLAN: ${input.shotPlan}`, ""];
  for (let i = 1; i <= input.references; i++) lines.push(`Image ${i}: a reference (who or where).`);
  lines.push(`Image ${input.references + 1}: candidate A.`, `Image ${input.references + 2}: candidate B.`, "", "Which candidate matches the plan better?");
  return lines.join("\n");
}

/** A2.5 film-level judge (bump the version when the text changes). */
export const FILM_PROMPT_VERSION = "film-v1";
export const FILM_SYSTEM = `You are a film editor judging a storyboard before any video is made: the shot list and one
keyframe per shot, in film order. Answer four questions "yes" or "no", each with a reason of at most
15 words that names the shots involved. When in doubt, answer the way that flags a problem.
- story: looking at the keyframes in order (with the shot list), can you tell what happens from start to end?
- follows: does each shot follow from the one before (same people and place where they continue,
  positions and light that carry over, a clear reason for every cut)?
- removable: could any one shot be removed without losing anything (it repeats another or adds
  nothing)? "yes" names that shot in "shot" (its id).
- payoff: does the ending pay off the opening (the last shot answers or completes what the first set up)?
Reply with JSON only:
{"story": {"answer": "yes", "reason": "..."}, "follows": {...}, "removable": {"answer": "no", "reason": "...", "shot": "s2"}, "payoff": {...}}`;

export function filmPrompt(input: { title: string; beats: { id: string; kind: string; text: string }[]; shots: { id: string; beatId?: string; action: string; camera: string }[] }): string {
  const lines = [`Film: ${input.title}`, "", "Beats:", ...input.beats.map((b) => `- ${b.id} (${b.kind}): ${b.text}`), "", "Shots in order (Image N is shot N's keyframe):"];
  input.shots.forEach((s, i) => lines.push(`Image ${i + 1} = shot ${s.id}${s.beatId ? ` [beat ${s.beatId}]` : ""}, ${s.camera}: ${s.action}`));
  return lines.join("\n");
}


/**
 * Two keyframes per call (quota): two SEPARATE shots, each with its own references and plan,
 * judged independently. Used only when calibration shows it agrees with one-per-call judging.
 */
export const CONTINUITY_PAIR_SYSTEM = `${CONTINUITY_SYSTEM.replace(/Reply with JSON only:[\s\S]*$/, "")}
TWO SHOTS IN ONE REQUEST. You get two different shots, SHOT A and SHOT B, each with its own images
and plan. Judge each one on its own, exactly as if it came alone: never compare A with B, never let
one influence the other. Reply with JSON only: {"a": <the verdict for SHOT A>, "b": <the verdict for SHOT B>},
each verdict in the single-shot format: {"medium": "...", "mediumConsistent": true, "people": 1, "samePersonRepeated": false,
"interior": false, "animals": 0, "creatures": [...], "checks": {...}, "reason": "..."} ("animals" and "creatures" only when that shot asks for them)`;

export function continuityPairPrompt(a: ContinuityPromptInput, b: ContinuityPromptInput, imagesInA: number): string {
  return ["SHOT A", continuityPrompt(a), "", "SHOT B", continuityPrompt({ ...b, startAt: imagesInA + 1 })].join("\n");
}

/** Editor pass §8: one cut, two images (the last frame of the shot before, the first frame of the shot after, both trimmed). */
export const CUT_PROMPT_VERSION = "cut-v1";
export const CUT_SYSTEM = `You are a film editor checking ONE cut. Image 1 is the LAST frame of the shot before the cut;
Image 2 is the FIRST frame of the shot after it, as the audience sees them back to back. Answer four
questions "yes", "no" or "n/a", each with a reason of at most 15 words. When in doubt, answer the way that
flags a problem. A change of camera size or angle is NOT a problem by itself: judge what carries across.
- person: is it the same person (face, hair, outfit, accessories), in a position that follows from Image 1?
  "n/a" only when nobody is visible in one of the images.
- place: is it the same place (terrain, landmarks, weather)? "n/a" when the shot list says the place changes.
- light: do the time of day, light direction and colour carry across (no jump from dawn to noon, no new sun)?
- direction: does screen direction hold (someone moving or facing left-to-right keeps that direction)?
  "n/a" when nobody moves or faces a side.
Reply with JSON only:
{"person": {"answer": "yes", "reason": "..."}, "place": {...}, "light": {...}, "direction": {...}, "reason": "one line overall"}`;

export function cutPrompt(input: {
  from: { id: string; action: string; camera?: string; endState?: string };
  to: { id: string; action: string; camera?: string };
  timePasses?: boolean;
}): string {
  const shot = (s: { id: string; action: string; camera?: string }) => `shot ${s.id}${s.camera ? `, ${s.camera}` : ""}: ${s.action}`;
  return [
    `Image 1 = the last frame of ${shot(input.from)}${input.from.endState ? ` (it ends: ${input.from.endState})` : ""}`,
    `Image 2 = the first frame of ${shot(input.to)}`,
    input.timePasses ? "The plan says time passes between these shots (a dissolve): light and positions may change; person and place must still match." : "No time passes between these shots: the action continues straight across the cut.",
  ].join("\n");
}
