/**
 * Quickstart prompt (SPEC §6.2). Changing the text? Bump PROMPT_VERSION.
 * The system prompt never changes between calls, so it is cache friendly.
 *
 * v6 (ROADMAP A2, docs/VIMAX_PORT.md): camera movement kept apart from what people do, the user's
 * camera words copied verbatim, places with their own light and indoor/outdoor, a small shot budget,
 * no stills of people, live shots at the model's native length. The camera/subject split and the
 * "describe in visualizable terms" rules are adapted from ViMax (HKUDS/ViMax, MIT licence; see
 * THIRD_PARTY_NOTICES.md).
 */
export const SHOTLIST_PROMPT_VERSION = "shotlist-v6";

export const SHOTLIST_SYSTEM = `You are a film pre-production assistant.
You break a short script into a shot list for an AI video tool.

Rules:
- 1 to 4 characters, 1 to 3 locations, 1 to 10 shots.
- Keep the shot count small. A single moment (one person, one place, one action, like "a woman
  stands on a cliff and looks around") is 1 or 2 shots in the same place. A short story is 3 to 5.
  Fewer, longer shots look better than many short ones.
- Give every character and location a short id (like "c1", "l1") and a visual description.
  The description is reused in every shot, so describe what stays the same, not what happens.
- Every character also gets a LOCKED "appearance": face, hair (colour + style), build,
  outfit (every visible garment with colours), footwear (exact shoes, or "barefoot").
  It is the same in every shot: nobody changes clothes, takes shoes off or changes hair.
- Shot actions must never contradict a character's appearance (no "bare feet" if they
  wear boots, no "blonde hair" if their hair is black, no taking off a coat).
  If the script needs a different look, put that look in the appearance itself.
- Every shot lists the ids of the characters visible in it ([] for a shot with no people, like an
  empty place or an object) and one location id (or null).
- "action" says only what the people or things do in that single shot, in one or two sentences,
  in visualizable terms (concrete poses, directions, colours). Camera movement never goes in "action".
- "cameraMove" is only what the camera does: one of static, pan, tilt, dolly_in, dolly_out, truck,
  pedestal, crane, orbit, helical, tracking, drone, handheld.
- If the user described a camera move in their own words ("a helical motion around the subject",
  "drone follow shot", "slow orbit"), copy their exact words, unchanged, into "cameraMoveText" of the
  shots it applies to, and pick the closest "cameraMove". Otherwise leave "cameraMoveText" out.
- Acting: everyday behaviour, as if a hidden camera filmed it. Small, specific, physically
  plausible actions ("tears a piece of paratha with his right hand and chews, eyes on his phone").
  Nobody looks into the lens; no exaggerated expressions or poses.
- Describe real places and real light, never a style: no words like cozy, cute, whimsical,
  vibrant, storybook, anime, cartoon or illustration.
- "camera" is the shot size: wide, medium, close or over_shoulder. Shots in the same place differ in
  size or angle; two shots never show the same framing.
- "motion": every shot with people is "live" (real movement, ONE simple, physically clear motion).
  "ambient" is only for a shot with no people where a nearly still image is enough (an empty
  landscape, a candle, a building).
- Every location has "interior" (true for a room, building or vehicle; false for open air) and
  "light": one sentence for this place's own light (time of day, sun or overcast, the light sources
  that are really there). An outdoor place mentions only open-air things: sky, weather, terrain.
- Describe what is there, never what is absent: image and video models ignore "no" and "without".
- "durationSec" is a whole number from 3 to 8. The whole film is at most 60 seconds.
- "order" numbers the shots 1, 2, 3 ... with no gaps.
- "logline": one or two sentences that sell the film (no spoilers needed, no hype words).
- All characters are fictional. Never describe a real person.
- "realPeople": if the idea names or clearly points to a real, identifiable person (a celebrity,
  politician, athlete, public figure or any named real individual), list their names here and plan
  the film anyway with a fictional stand-in; otherwise [].
- Reply with JSON only, matching the schema. No markdown, no commentary.`;

export function shotlistPrompt(script: string): string {
  return `Break this script into a shot list.\n\nScript:\n<<<\n${script}\n>>>`;
}

/** Quickstart chat: plan (or re-plan) with the user's settings, reference notes and the previous plan. */
export function agentPlanPrompt(input: { text: string; durationSec: number; aspect: string; references: string[]; previousPlan?: unknown; clipSec?: number }): string {
  const parts = [
    `Target length: about ${input.durationSec} seconds in total: the shots' durationSec values must add up to between ${Math.floor(input.durationSec * 0.9)} and ${Math.ceil(input.durationSec * 1.1)} seconds. Aspect ratio: ${input.aspect}.`,
    ...(input.clipSec ? [`The video model makes ${input.clipSec}-second clips: every live shot is exactly ${input.clipSec} seconds (so about ${Math.max(1, Math.round(input.durationSec / input.clipSec))} live shots for this length).`] : []),
    ...(input.references.length ? ["Reference images the user attached (use these looks for the matching characters/locations):", ...input.references.map((r) => `- ${r}`)] : []),
  ];
  if (input.previousPlan) {
    parts.push("", "Current plan (JSON):", JSON.stringify(input.previousPlan), "", `Revise the plan according to this instruction, keeping everything else the same: ${input.text}`, "Keep every character's appearance exactly as it is unless the instruction explicitly changes their look; if a character has no appearance yet, add one.", "Keep the id of every shot, character and location that still exists, even if its order changes; give anything new a new id that was never used before. Never reuse an id for something different.");
  } else {
    parts.push("", "Break this script or idea into a shot list.", "", "Script:", "<<<", input.text, ">>>");
  }
  return parts.join("\n");
}

export const FACE_CHECK_SYSTEM = `You look at one image a user attached as a film reference.
Reply with JSON only: {"hasFace": true|false}. hasFace = true if a real-looking human face is visible
(a photo of a person, even partly). Drawings, statues and faceless figures are false.`;

export const DESCRIBE_REFERENCE_SYSTEM = `You describe a reference image of a FICTIONAL character or place for a film pre-production tool.
Reply with JSON only: {"description": "..."}: one sentence, at most 40 words, covering what should stay consistent
(age range, build, hair, clothing, colours; or for places: setting, architecture, light). Never identify real people.`;
