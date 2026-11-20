import { z } from "zod";
import { CONTINUITY_SYSTEM, continuityPrompt, FILM_SYSTEM, filmPrompt, PICK_SYSTEM, pickPrompt, type LlmClient } from "@frameloop/llm";
import { checkContinuityReply, ContinuityReplySchema, filmProblems, FilmReplySchema, scoreShot, type FilmReply, type ShotVerdict } from "@frameloop/shared";

export interface JudgeInput {
  frames: Buffer[]; // four frames of the shot (JUDGE_FRAMES)
  sheets: Buffer[]; // character sheet image(s)
  location?: Buffer;
  characters: string[]; // character descriptions, same order as sheets
  locationText?: string;
  action: string;
  otherShots?: Buffer[]; // keyframes of other shots in the same film (max 2): outfit/look must match across shots
  projectId?: string; // for LLM budget + logging; evals leave it empty
  shotPlan?: string; // keyframes: the planned first frame -> camera size + action checks
  plannedPeople?: number; // peopleCount check
  interior?: boolean; // the place is planned indoors / outdoors
  accessories?: string[]; // "Name: item" to check one by one
  model?: string; // judge with this model only (golden runs pin their judge)
  previousShot?: Buffer; // keyframes: the previous shot in the same place (framing check)
  emotion?: string; // the user's emotion words the face must show
  surface?: string; // what the place/surface must be
  crowd?: boolean; // bystanders belong in the place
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
  const images = [...input.sheets, ...(input.location ? [input.location] : []), ...others, ...(input.previousShot ? [input.previousShot] : []), ...input.frames];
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
      plannedPeople: input.plannedPeople,
      interior: input.interior,
      accessories: input.accessories,
      previousShot: !!input.previousShot,
      emotion: input.emotion,
      surface: input.surface,
      crowd: input.crowd,
    }),
    images: images.map((data) => ({ mimeType: "image/png", data })),
    projectId: input.projectId,
    ...(input.model ? { model: input.model } : {}),
    check: checkContinuityReply,
  });
  return { ...scoreShot(value, { photographic: true }), model }; // Q4 adds the look lock; photographic is the default
}

/**
 * Best-of-N, pairwise (ViMax BestImageSelector, adapted): two candidate keyframes for one shot;
 * returns 0 (A) or 1 (B), the one that matches the plan better.
 */
export async function pickBetter(llm: LlmClient, input: { shotPlan: string; references: Buffer[]; a: Buffer; b: Buffer; projectId?: string; model?: string }): Promise<{ pick: 0 | 1; reason: string; model: string }> {
  const { value, model } = await llm.structured(z.object({ pick: z.enum(["A", "B"]), reason: z.string().min(1).max(200) }), {
    purpose: "continuity",
    system: PICK_SYSTEM,
    prompt: pickPrompt({ shotPlan: input.shotPlan, references: input.references.length }),
    images: [...input.references, input.a, input.b].map((data) => ({ mimeType: "image/png", data })),
    projectId: input.projectId,
    ...(input.model ? { model: input.model } : {}),
  });
  return { pick: value.pick === "A" ? 0 : 1, reason: value.reason, model };
}

/** A2.5 film-level judge: the shot list + every keyframe in film order -> four yes/no answers. */
export async function judgeFilm(llm: LlmClient, input: { title: string; beats: { id: string; kind: string; text: string }[]; shots: { id: string; beatId?: string; action: string; camera: string }[]; keyframes: Buffer[]; projectId?: string; model?: string }): Promise<FilmReply & { model: string; problems: string[] }> {
  const { value, model } = await llm.structured(FilmReplySchema, {
    purpose: "continuity",
    system: FILM_SYSTEM,
    prompt: filmPrompt(input),
    images: input.keyframes.map((data) => ({ mimeType: "image/png", data })),
    projectId: input.projectId,
    ...(input.model ? { model: input.model } : {}),
  });
  return { ...value, model, problems: filmProblems(value) };
}
