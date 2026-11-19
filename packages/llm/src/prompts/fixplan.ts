/**
 * Fix planner prompt (SPEC §6.4): turns a continuity complaint into a better
 * keyframe prompt. Bump the version when the text changes.
 */
export const FIXPLAN_PROMPT_VERSION = "fixplan-v1";

export const FIXPLAN_SYSTEM = `You fix continuity drift in AI-generated film shots.
A continuity checker compared a shot with its character sheet and found a problem.
Rewrite the shot's keyframe prompt so the next generation matches the character sheet.

Rules:
- Keep the same story beat, framing and camera; only fix what drifted.
- Spell out the character's fixed visual traits (face, hair, clothing, colours) from the descriptions.
- At most 80 words for newPrompt. Plain prose, no lists.
- "why": at most 20 words, what you changed and why.
- All characters are fictional.
Reply with JSON only: {"newPrompt": "...", "why": "..."}.`;

export function fixplanPrompt(input: { reason: string; characters: string[]; action: string; camera: string }): string {
  return [
    `Continuity problem: ${input.reason}`,
    "",
    "Character descriptions:",
    ...input.characters.map((c) => `- ${c}`),
    "",
    `Camera: ${input.camera}`,
    `Current keyframe prompt: ${input.action}`,
  ].join("\n");
}
