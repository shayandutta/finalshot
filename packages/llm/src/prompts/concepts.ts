import { CONCEPT_COUNT, CONCEPT_DEVICES, deviceText, type Concept } from "@frameloop/shared";

/**
 * Part 1 Creative Director (Shayan, 2026-11-23): the stage BEFORE the screenwriter. The idea becomes 3 distinct
 * concepts (logline, world rule, device, motif + anchor, transition language, sound, payoff); a second call scores
 * them for surprise, clarity, emotional turn and feasibility on our engine. Original concepts only: never a
 * reference film's. Changing the text? Bump CONCEPTS_PROMPT_VERSION.
 */
export const CONCEPTS_PROMPT_VERSION = "concepts-v2"; // v2 (batch 2, E): "surreal" = the impossible elements the world rule shows

/** What our engine films well (the judge's feasibility score and the concept writer's limits). */
export const ENGINE_LIMITS = "Our engine makes live-action, photographic shorts from clips of at most 5 seconds each. It is best at calm wide shots with the people or subjects small in the frame, and each film has exactly one close-up (the emotional hero shot). No spoken dialogue, no text on screen, no crowds doing complex choreography, no fast fights, fictional people only.";

export const CONCEPTS_SYSTEM = `[Role]
You are a creative director for very short live-action films. You find the one strange, clear idea that turns a plain premise into a film people remember.

[Task]
From the user's idea, write exactly ${CONCEPT_COUNT} clearly different concepts for the film.

[Output]
JSON only: {"concepts": [<concept>, <concept>, <concept>]}. Each concept:
- "title": a short working title.
- "logline": one sentence: who, what they want, and the turn.
- "worldRule": ONE strange, clear rule the film's world runs on (e.g. "every time the door closes, a year passes outside"). It must be visible on screen, never explained in words.
- "device": the film's structural device, one of: ${CONCEPT_DEVICES.map((d) => `"${d}" = ${deviceText(d)}`).join("; ")}.
- "motif": the visual motif that recurs and changes (a shape, a colour, a movement).
- "anchorObject": the one physical object the motif lives in; it appears in the opening and in the final shot.
- "transitionLanguage": how the cuts happen THROUGH the world rule (a match cut on the anchor object, a push-through, an object wipe...), so the editing itself shows the rule.
- "sound": the sound idea: a pulse, a ticking, a silence beat, and where it lands.
- "payoff": the ending, which reframes the opening image (we see the first shot differently after the last).
- "surreal" (optional): when the world rule shows something impossible on screen, list each impossible element:
  [{"element": "a humpback whale", "behaviour": "floats slowly in the sky over the rooftops", "scale": "huge, 30 times a person's height"}],
  at most 3. It is filmed as if real (real light, shadows, haze). Leave it out for a grounded concept.

[Guidelines]
- Keep the user's core idea and every explicit instruction in it (people, places, actions, mood); the concept adds the rule, the device and the shape, it does not replace the idea.
- The 3 concepts differ in world rule AND device; at least two different devices.
- Original only: never copy, retell or name the concept of any existing film, short, ad or music video, including any reference the user mentions; take only a general mood from it.
- Filmable on our engine: ${ENGINE_LIMITS}
- Simple beats complicated: a viewer understands the world rule within the first two shots without words.
- All people fictional; nothing unsafe.`;

export const CONCEPT_JUDGE_SYSTEM = `[Role]
You are a strict festival programmer for very short live-action films, judging concepts before anything is shot.

[Task]
Score each of the ${CONCEPT_COUNT} concepts from 1 to 10 on four criteria, independently:
- "surprise": is the world rule fresh and unexpected, not a familiar trope? Copying a known film's concept scores 1.
- "clarity": would a viewer understand the rule and the device within seconds, without words?
- "emotionalTurn": does the payoff land a real feeling and reframe the opening?
- "feasibility": can our engine film it well? ${ENGINE_LIMITS} Concepts that need many close-ups, fast action, dialogue, text or exact timing within one clip score low.

[Output]
JSON only: {"scores": [{"index": 0, "surprise": n, "clarity": n, "emotionalTurn": n, "feasibility": n, "note": "one short sentence: the main strength or problem"}, ...]}, one entry per concept, indices 0 to ${CONCEPT_COUNT - 1}.
Use the full range; do not give every concept the same scores.`;

/** The concept writer's input: the idea (or the user's script in Script mode), the film's length, things to avoid. */
export function conceptsPrompt(input: { text: string; durationSec: number; mode: "idea" | "script"; avoid?: string[]; note?: string }): string {
  const parts = [
    "<USER_REQUIREMENT>",
    `A ${input.durationSec}-second live-action short film, no spoken dialogue.`,
    ...(input.mode === "script" ? ["This is the user's own script. The concept is an optional LAYER on top of it: it may add a world rule, motif, anchor object, transition language, sound and a payoff framing, but it must fit the script's scenes, places and order exactly as written; never rewrite the script."] : []),
    ...(input.note ? [`The user asks for these concepts: ${input.note}`] : []),
    ...(input.avoid?.length ? ["Make all 3 different from these concepts the user already saw:", ...input.avoid.map((a) => `- ${a}`)] : []),
    "</USER_REQUIREMENT>",
    "",
    input.mode === "script" ? "<USER_SCRIPT>" : "<IDEA>",
    input.text,
    input.mode === "script" ? "</USER_SCRIPT>" : "</IDEA>",
  ];
  return parts.join("\n");
}

/** The judge's input: the 3 concepts, numbered from 0. */
export function conceptJudgePrompt(input: { text: string; durationSec: number; concepts: Concept[] }): string {
  return [
    `<IDEA>\n${input.text.slice(0, 3000)}\n</IDEA>`,
    `Film length: ${input.durationSec} seconds.`,
    "",
    "<CONCEPTS>",
    ...input.concepts.map((c, i) => `Concept ${i}: ${JSON.stringify(c)}`),
    "</CONCEPTS>",
  ].join("\n");
}
