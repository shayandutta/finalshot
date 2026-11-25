import { round4 } from "@frameloop/shared";
import { z } from "zod";
import { PermanentError, TransientError } from "../types";
import { faceMaskPng, pngSize, type NormBox } from "./png";
import { falResult, falStatus, falSubmit, parseFalJobId, type FalAuth } from "./queue";
import { checkFalBudget, type FalBudget } from "./spend";
import { falDownload, falUpload } from "./storage";
import { zipFiles } from "./zip";

/**
 * Trained per-person face model (Shayan 2026-11-26: "if we can train face models then why not"), fal endpoints read
 * 2026-11-26 (llms.txt + model pages):
 * - TRAIN fal-ai/flux-lora-fast-training: images_data_url (zip; no captions -> trigger_word is the caption), trigger_word,
 *   steps, create_masks (face mask for people); output diffusers_lora_file.url. "$2 per training run (scales linearly
 *   with steps)". Page: "Commercial usage rights included for trained models".
 * - REFINE fal-ai/flux-lora/inpainting: prompt, image_url, mask_url, loras [{path, scale 0-4}], strength (0.01-1),
 *   num_inference_steps, guidance_scale, image_size {width,height}, seed, output_format, enable_safety_checker;
 *   output images[0].url. "$0.035 per megapixel", rounded UP to the nearest megapixel. licenseType "commercial".
 * Licence (BFL FLUX.1 [dev] licence §2(d), read 2026-11-26): outputs may be used commercially; §2(e) asks for content
 * filtering (we keep fal's safety checker ON) and an AI disclosure where the law requires it.
 *
 * The HYBRID: Gemini still composes the keyframe (place, clothes, light, framing); the LoRA only repaints the face region.
 */
export const FACE_TRAINER = "fal-ai/flux-lora-fast-training";
export const FACE_REFINE_MODEL = "fal-ai/flux-lora/inpainting";
export const FACE_TRAIN_STEPS = 1000; // fal's example value; TUNING
/** fal: 4 at the least, "the more the better"; we ask for 10-20 (photo guide). */
export const FACE_MIN_PHOTOS = 10;
export const FACE_MAX_PHOTOS = 20;
/** TUNING: how much of the masked face is repainted (1 = from scratch). Low enough to keep pose / light / expression. */
export const FACE_REFINE_STRENGTH = 0.6;
/** TUNING: LoRA weight in the refine pass. */
export const FACE_LORA_SCALE = 1;

/** "$2 per training run", linear in steps (assumed: $2 at fal's 1000-step example; NOT MEASURED). */
export const faceTrainUsd = (steps = FACE_TRAIN_STEPS) => round4((2 * steps) / 1000);
/** $0.035 per megapixel, rounded up to the nearest megapixel. */
export const faceRefineUsd = (width: number, height: number) => round4(0.035 * Math.max(1, Math.ceil((width * height) / 1e6)));

/** A rare token the LoRA learns as this person (lowercase letters only, never a real word). */
export function triggerWordFor(seed: string): string {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const letters = "bcdfghjklmnpqrstvwxz";
  let out = "";
  for (let i = 0; i < 5; i++) { out += letters[h % letters.length]; h = Math.floor(h / letters.length) + 7919 * (i + 1); }
  return `fs${out}`;
}

/** The training zip: photos only (fal captions each with the trigger word). */
export function trainingZip(photos: { bytes: Buffer; ext: "png" | "jpg" | "webp" }[]): Buffer {
  return zipFiles(photos.map((p, i) => ({ name: `photo_${String(i + 1).padStart(2, "0")}.${p.ext}`, data: p.bytes })));
}

export interface TrainRequest { photos: { bytes: Buffer; ext: "png" | "jpg" | "webp" }[]; triggerWord: string; steps?: number }

/** The exact trainer body (minus the zip URL), stored on the FaceModel row. */
export function trainBody(zipUrl: string, triggerWord: string, steps = FACE_TRAIN_STEPS): Record<string, unknown> {
  return { images_data_url: zipUrl, trigger_word: triggerWord, steps, create_masks: true, is_style: false, enable_safety_checker: true };
}

const TrainResult = z.object({ diffusers_lora_file: z.object({ url: z.string().url() }) }).passthrough();
const ImageResult = z.object({ images: z.array(z.object({ url: z.string() })).min(1) }).passthrough();

/**
 * Starts a training run: checks the fal cap first, zips + uploads the photos, submits. Returns the provider job id
 * ("<request_id>@<trainer>") to store and poll later (the run takes minutes).
 */
export async function startFaceTraining(auth: FalAuth, req: TrainRequest, budget?: FalBudget): Promise<{ providerJobId: string; costUsd: number; request: Record<string, unknown> }> {
  if (req.photos.length < FACE_MIN_PHOTOS) throw new PermanentError(`a face model needs at least ${FACE_MIN_PHOTOS} photos (has ${req.photos.length})`);
  if (req.photos.length > FACE_MAX_PHOTOS) throw new PermanentError(`at most ${FACE_MAX_PHOTOS} photos per face model (has ${req.photos.length})`);
  if (!/^[a-z]{4,16}$/.test(req.triggerWord)) throw new PermanentError("trigger word must be 4-16 lowercase letters");
  const steps = req.steps ?? FACE_TRAIN_STEPS;
  const costUsd = faceTrainUsd(steps);
  checkFalBudget(budget, costUsd);
  const zipUrl = await falUpload(auth, trainingZip(req.photos), "application/zip", `face-${req.triggerWord}.zip`);
  const request = trainBody(zipUrl, req.triggerWord, steps);
  return { providerJobId: await falSubmit(auth, FACE_TRAINER, request), costUsd, request: { ...request, images_data_url: "(uploaded zip)", photos: req.photos.length } };
}

/** One look at a training run: still going, done (the LoRA URL), or failed. */
export async function faceTrainingStatus(auth: FalAuth, providerJobId: string): Promise<{ state: "running" } | { state: "ready"; loraUrl: string } | { state: "failed"; error: string }> {
  if (parseFalJobId(providerJobId).model !== FACE_TRAINER) throw new PermanentError(`not a face training job: ${providerJobId}`);
  const s = await falStatus(auth, providerJobId);
  if (s.status !== "COMPLETED") return { state: "running" };
  if (s.error) return { state: "failed", error: `fal: ${s.error}`.slice(0, 300) };
  const parsed = TrainResult.safeParse(await falResult(auth, providerJobId));
  return parsed.success ? { state: "ready", loraUrl: parsed.data.diffusers_lora_file.url } : { state: "failed", error: "fal returned no LoRA file" };
}

export interface FaceLora { loraUrl: string; triggerWord: string }

/** What one refine pass sends (images as data URIs; the mask covers the face box only). */
export function refineBody(frame: Buffer, box: NormBox, lora: FaceLora, opts: { prompt?: string; seed?: number } = {}): Record<string, unknown> {
  const size = pngSize(frame);
  if (!size) throw new PermanentError("face refine needs the keyframe as a PNG");
  const mask = faceMaskPng(size, box);
  const look = opts.prompt ? `, ${opts.prompt}` : "";
  return {
    prompt: `a photo of ${lora.triggerWord}, the same person, natural skin texture, same expression, same lighting${look}`,
    image_url: `data:image/png;base64,${frame.toString("base64")}`,
    mask_url: `data:image/png;base64,${mask.toString("base64")}`,
    loras: [{ path: lora.loraUrl, scale: FACE_LORA_SCALE }],
    strength: FACE_REFINE_STRENGTH,
    num_inference_steps: 28,
    guidance_scale: 3.5,
    image_size: size,
    output_format: "png",
    enable_safety_checker: true,
    ...(opts.seed !== undefined ? { seed: opts.seed } : {}),
  };
}

export interface FaceRefineResult { frame: Buffer; costUsd: number; providerJobId: string }

/**
 * The LoRA face-refine pass on fal (inpainting the face box only). Checks the fal cap first; polls until done
 * (`sleep` injectable for tests); returns the repainted frame and its cost (from the frame's megapixels).
 */
export class FalLoraFaceRefine {
  readonly id = `fal:${FACE_REFINE_MODEL}`;
  constructor(private readonly auth: FalAuth, private readonly budget?: FalBudget, private readonly opts: { sleep?: (ms: number) => Promise<void>; timeoutMs?: number; pollMs?: number } = {}) {}

  estimateUsd(frame: Buffer): number {
    const s = pngSize(frame);
    return s ? faceRefineUsd(s.width, s.height) : faceRefineUsd(2048, 2048);
  }

  async refine(input: { frame: Buffer; faceBox: NormBox; lora: FaceLora; prompt?: string; seed?: number }): Promise<FaceRefineResult> {
    const costUsd = this.estimateUsd(input.frame);
    checkFalBudget(this.budget, costUsd);
    const body = refineBody(input.frame, input.faceBox, input.lora, { ...(input.prompt ? { prompt: input.prompt } : {}), ...(input.seed !== undefined ? { seed: input.seed } : {}) });
    const providerJobId = await falSubmit(this.auth, FACE_REFINE_MODEL, body);
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const deadline = Date.now() + (this.opts.timeoutMs ?? 5 * 60_000);
    for (;;) {
      const s = await falStatus(this.auth, providerJobId);
      if (s.status === "COMPLETED") {
        if (s.error) throw new PermanentError(`face refine failed: ${s.error}`.slice(0, 300));
        const parsed = ImageResult.safeParse(await falResult(this.auth, providerJobId));
        if (!parsed.success) throw new PermanentError("face refine returned no image");
        const url = parsed.data.images[0]!.url;
        const frame = url.startsWith("data:") ? Buffer.from(url.slice(url.indexOf(",") + 1), "base64") : await falDownload(url, this.auth.fetchFn);
        return { frame, costUsd, providerJobId };
      }
      if (Date.now() > deadline) throw new TransientError("face refine took too long");
      await sleep(this.opts.pollMs ?? 3000);
    }
  }
}
