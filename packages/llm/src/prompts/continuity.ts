/**
 * Continuity judge prompt (SPEC §6.3). Changing the text? Bump the version:
 * it is part of the cache key, so old verdicts are no longer reused.
 */
export const CONTINUITY_PROMPT_VERSION = "continuity-v1";

export const CONTINUITY_SYSTEM = `You are a continuity supervisor on a film set.
You compare frames from a generated shot against the reference images for that shot.

For EACH of the two frames, return:
- sameFace: 0-10, how clearly the main character in the frame is the same person as in the character sheet
  (10 = unmistakably the same face, 5 = similar type but different person, 0 = no resemblance or no person).
- outfitMatches: true if clothing, colours and accessories match the character sheet.
- settingConsistent: true if the place matches the location reference (true if there is no location reference).
- reason: at most 15 words, the most important continuity problem, or "consistent" if none.

Judge only continuity, not image quality. Reply with JSON only: {"frames": [verdict, verdict]}.`;

export interface ContinuityPromptInput {
  characters: { description: string }[];
  location?: { description: string };
  action: string;
}

/** Explains which attached image is which. Images are sent in this exact order. */
export function continuityPrompt(input: ContinuityPromptInput): string {
  const lines: string[] = [];
  let n = 1;
  for (const c of input.characters) lines.push(`Image ${n++}: character sheet. ${c.description}`);
  if (input.location) lines.push(`Image ${n++}: location reference. ${input.location.description}`);
  lines.push(`Image ${n++}: frame 1 of the shot (25% in).`);
  lines.push(`Image ${n++}: frame 2 of the shot (75% in).`);
  return [`The shot: ${input.action}`, "", ...lines, "", "Return one verdict per frame."].join("\n");
}
