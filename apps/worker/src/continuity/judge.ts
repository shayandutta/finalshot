import { CONTINUITY_SYSTEM, continuityPrompt, type LlmClient } from "@frameloop/llm";
import { checkContinuityReply, ContinuityReplySchema, scoreShot, type ShotVerdict } from "@frameloop/shared";

export interface JudgeInput {
  frames: Buffer[]; // two frames of the shot (25% and 75%)
  sheets: Buffer[]; // character sheet image(s)
  location?: Buffer;
  characters: string[]; // character descriptions, same order as sheets
  locationText?: string;
  action: string;
  projectId?: string; // for LLM budget + logging; evals leave it empty
}

/**
 * The continuity judge (SPEC §6.3), shared by the worker and the evals:
 * one vision call per shot, all images in a fixed order the prompt explains,
 * per-frame verdicts -> one green / amber / red score.
 */
export async function judgeShot(llm: LlmClient, input: JudgeInput): Promise<ShotVerdict> {
  const images = [...input.sheets, ...(input.location ? [input.location] : []), ...input.frames];
  const { value } = await llm.structured(ContinuityReplySchema, {
    purpose: "continuity",
    system: CONTINUITY_SYSTEM,
    prompt: continuityPrompt({
      characters: input.characters.map((description) => ({ description })),
      location: input.location ? { description: input.locationText ?? "" } : undefined,
      action: input.action,
    }),
    images: images.map((data) => ({ mimeType: "image/png", data })),
    projectId: input.projectId,
    check: checkContinuityReply,
  });
  return scoreShot(value.frames);
}
