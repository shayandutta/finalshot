import { round4 } from "./pricing";

/**
 * Cheap setup (Shayan 2026-11-29, docs/CHEAP_SETUP_1129.md): portraits, place plates and keyframes on a fal image model
 * when the film's clips are on fal (H3 or "best value" mix), instead of Gemini 3 Pro Image on Vertex (~$0.13 / image,
 * measured from out/spend/ledger.jsonl). Ids, inputs and prices from fal's public llms.txt model pages, read 2026-11-29.
 * Quality on our films: NOT MEASURED (contact-sheet bake-off pending).
 */
export interface FalImageModel {
  key: string;
  label: string;
  /** text-to-image endpoint (no reference images); null = this model has none (the default model's is used, recorded) */
  t2i: string | null;
  /** multi-reference edit endpoint (image_urls) */
  edit: string;
  /** $ per output image at the resolution we request */
  usdPerImage: number;
  /** references the endpoint uses; more are dropped (people / products first: the worker orders them) */
  maxRefs: number;
  /** how the request names the size */
  size: "image_size" | "aspect_resolution";
  /** the resolution sent when size = aspect_resolution */
  resolution?: "1K" | "2K";
  /** the endpoint takes a seed */
  seed: boolean;
  /** the prompt names references as @Image1..N (Kling O1) instead of "Image 1" */
  atImageRefs: boolean;
  source: string;
}

export const FAL_IMAGE_MODELS: Record<string, FalImageModel> = {
  // default: one model family for references AND keyframes (same look), up to 10 refs, 2K-4K native output, flat price
  "seedream5-lite": {
    key: "seedream5-lite", label: "Seedream 5 Lite (fal)",
    t2i: "fal-ai/bytedance/seedream/v5/lite/text-to-image", edit: "fal-ai/bytedance/seedream/v5/lite/edit",
    usdPerImage: 0.035, maxRefs: 10, size: "image_size", seed: false, atImageRefs: false,
    source: "fal llms.txt seedream/v5/lite text-to-image + edit: $0.035 per image, read 2026-11-29",
  },
  // cheapest; @Image refs; refs required (no text-to-image endpoint: 404 on 2026-11-29); 1K is the priced default
  "kling-o1": {
    key: "kling-o1", label: "Kling O1 Image (fal)",
    t2i: null, edit: "fal-ai/kling-image/o1",
    usdPerImage: 0.028, maxRefs: 10, size: "aspect_resolution", resolution: "1K", seed: false, atImageRefs: true,
    source: "fal llms.txt kling-image/o1: $0.028 per image (1K default), read 2026-11-29",
  },
  // Gemini 3.1 Flash Image on fal: $0.08 at 1K, 2K = 1.5x = $0.12 (we ask 2K like the Vertex route)
  "nano-banana-2": {
    key: "nano-banana-2", label: "Nano Banana 2 (fal)",
    t2i: "fal-ai/nano-banana-2", edit: "fal-ai/nano-banana-2/edit",
    usdPerImage: 0.12, maxRefs: 14, size: "aspect_resolution", resolution: "2K", seed: true, atImageRefs: false,
    source: "fal llms.txt nano-banana-2 (+ /edit): $0.08 per 1K image, 2K x1.5 = $0.12, read 2026-11-29",
  },
};
export const DEFAULT_FAL_IMAGE_MODEL = "seedream5-lite";

/** The image nodes of the keyframe stage (the same set as the Gemini image route). */
export const FAL_IMAGE_NODE_TYPES: ReadonlySet<string> = new Set(["character_sheet", "location_ref", "shot_keyframe"]);

/** The film video routes whose stills go to fal: H3 (any fal:h3* id) and the "best value" mix. Pure. */
export function falKeyframeVideoRoute(videoModelId: string | null | undefined): boolean {
  return !!videoModelId && (videoModelId === "fal:mix" || videoModelId === "fal:h3" || videoModelId.startsWith("fal:h3"));
}

/**
 * Is the fal image route available here, and on which model? Never a silent swap: no FAL_KEY, mock mode,
 * FAL_KEYFRAMES=0 or an unknown FAL_IMAGE_MODEL = off, with the reason (stills stay on the existing engine).
 */
export function falImageConfig(env: Record<string, string | undefined>): { on: true; model: FalImageModel } | { on: false; reason: string } {
  if ((env.PROVIDER_MODE ?? "").trim() === "mock") return { on: false, reason: "PROVIDER_MODE=mock" };
  if (!env.FAL_KEY) return { on: false, reason: "needs FAL_KEY" };
  if ((env.FAL_KEYFRAMES ?? "").trim() === "0") return { on: false, reason: "FAL_KEYFRAMES=0" };
  const key = (env.FAL_IMAGE_MODEL ?? "").trim() || DEFAULT_FAL_IMAGE_MODEL;
  const model = FAL_IMAGE_MODELS[key];
  if (!model) return { on: false, reason: `unknown FAL_IMAGE_MODEL "${key}" (one of ${Object.keys(FAL_IMAGE_MODELS).join(", ")})` };
  return { on: true, model };
}

/** $ of one image: the edit price with refs, else the text-to-image price (Kling O1 without refs: the default's). */
export function falImageUsd(model: FalImageModel, refs: number): number {
  if (refs > 0 || model.t2i) return model.usdPerImage;
  return FAL_IMAGE_MODELS[DEFAULT_FAL_IMAGE_MODEL]!.usdPerImage;
}

/**
 * One still job's $ on the fal route (the API's per-job estimate: FILM_BUDGET_USD and the cost preview), or undefined
 * when the node / film / env is not on it. `refs` = the node's input images (its graph parents). Pure.
 */
export function falStillUsd(nodeType: string, videoModelId: string | null | undefined, refs: number, env: Record<string, string | undefined>): number | undefined {
  if (!FAL_IMAGE_NODE_TYPES.has(nodeType) || !falKeyframeVideoRoute(videoModelId)) return undefined;
  const cfg = falImageConfig(env);
  return cfg.on ? falImageUsd(cfg.model, Math.min(refs, cfg.model.maxRefs)) : undefined;
}

/** NOT MEASURED: gate redraws per image, the same planning constant as the Gemini route (GEMINI_KEYFRAME_REDRAWS). */
export const FAL_KEYFRAME_REDRAWS = 1.25;

/**
 * The plan's still images on the fal route: one per character / location / subject reference (no refs) + one per shot
 * keyframe (its people + products + place as refs) x the redraw factor. Undefined = the route is off for this film.
 */
export function falImagesUsd(
  plan: { shots: { characterIds: string[]; subjectIds?: string[]; locationId?: string | null }[]; characters: unknown[]; locations: unknown[]; subjects?: unknown[] },
  videoModelId: string | null | undefined,
  env: Record<string, string | undefined>,
): number | undefined {
  if (!falKeyframeVideoRoute(videoModelId)) return undefined;
  const cfg = falImageConfig(env);
  if (!cfg.on) return undefined;
  const refs = plan.characters.length + plan.locations.length + (plan.subjects?.length ?? 0);
  const refUsd = refs * falImageUsd(cfg.model, 0);
  const shotUsd = plan.shots.reduce((s, x) => s + falImageUsd(cfg.model, x.characterIds.length + (x.subjectIds?.length ?? 0) + (x.locationId ? 1 : 0)), 0);
  return round4((refUsd + shotUsd) * FAL_KEYFRAME_REDRAWS);
}
