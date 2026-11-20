import { CONTINUITY_SYSTEM, continuityPrompt, type LlmClient } from "@frameloop/llm";
import { checkContinuityReply, ContinuityReplySchema, scoreShot, type ShotVerdict } from "@frameloop/shared";

export interface JudgeInput {
  frames: Buffer[]; // four frames of the shot (JUDGE_FRAMES)
  sheets: Buffer[]; // character sheet image(s)
  location?: Buffer;
  characters: string[]; // character descriptions, same order as sheets
  locationText?: string;
  action: string;
  otherShots?: Buffer[]; // keyframes of other shots in the same film (max 2): outfit/look must match across shots
  projectId?: string; // for LLM budget + logging; evals leave it empty
  shotPlan?: string; // keyframes: the planned first frame -> shotMatch + interior
  model?: string; // judge with this model only (golden runs pin their judge)
}

/** Frames sampled per shot: start, one third, two thirds, end. */
export const JUDGE_FRAMES = [0.02, 0.33, 0.66, 0.98];

/**
 * The continuity judge v2 (QUICKSTART_MASTERPLAN D6), shared by the worker and the evals:
 * one vision call per shot, all images in a fixed order the prompt explains
 * (references, keyframes of OTHER shots of the same film, then this shot's frames),
 * one strict verdict (medium + 0-10 per criterion) -> green / amber / red.
 */
export async function judgeShot(llm: LlmClient, input: JudgeInput): Promise<ShotVerdict> {
  const others = (input.otherShots ?? []).slice(0, 2);
  const images = [...input.sheets, ...(input.location ? [input.location] : []), ...others, ...input.frames];
  const { value, model } = await llm.structured(ContinuityReplySchema, {
    purpose: "continuity",
    system: CONTINUITY_SYSTEM,
    prompt: continuityPrompt({
      characters: input.characters.map((description) => ({ description })),
      location: input.location ? { description: input.locationText ?? "" } : undefined,
      action: input.action,
      frames: input.frames.length,
      otherShots: others.length,
      shotPlan: input.shotPlan,
    }),
    images: images.map((data) => ({ mimeType: "image/png", data })),
    projectId: input.projectId,
    ...(input.model ? { model: input.model } : {}),
    check: checkContinuityReply,
  });
  return { ...scoreShot(value, { photographic: true }), model }; // Q4 adds the look lock; photographic is the default
}
