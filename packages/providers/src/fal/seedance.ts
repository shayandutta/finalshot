import { aspectOf, compileSeedancePrompt, estimateCredits, refVideoSecOf, seedanceDims, seedanceReferenceLegend, seedanceUsd, shapeableSpec, withRetakeNote, withSpeakingLine, type ResolvedSpec, type SeedanceRef, type SeedanceResolution } from "@frameloop/shared";
import { z } from "zod";
import { PermanentError, type GenInput, type ProviderAdapter, type ProviderStatus } from "../types";
import { falResult, falStatus, falSubmit, parseFalJobId, type FalAuth } from "./queue";
import { checkFalBudget, type FalBudget } from "./spend";
import { falUpload } from "./storage";

// last_frame: returned when the request sets return_last_frame (both endpoints' llms.txt, read 2026-11-26)
const Result = z.object({ video: z.object({ url: z.string().url() }), last_frame: z.object({ url: z.string().url() }).nullish() }).passthrough();

/** Seedance needs 4-15 s. */
const secondsFor = (input: GenInput) => Math.min(15, Math.max(4, Math.round(input.durationSec ?? 5)));

/** fal reference-to-video limits (llms.txt, 2026-11-26): 9 images, 3 videos, 3 audio clips, 12 files in all. */
export const SEEDANCE_REF_LIMITS = { images: 9, videos: 3, audios: 3, total: 12 } as const;

/** fal / ByteDance refusals (content policy, real faces): a clear message, never a paid retry. */
const REFUSAL = /content[_ ]?policy|policy violation|sensitive|real (human )?face|face detected|not allowed|moderation|nsfw/i;
export function seedanceRefusal(message: string): string | undefined {
  return REFUSAL.test(message) ? `Seedance refused this shot (content rules: ${message.slice(0, 200)}). Change the shot or its reference photos; it is not retried automatically.` : undefined;
}

/**
 * Job-time inputs (set by the worker on GenInput.params, never on node params: they are not hashed):
 * - refVideoUrls / refAudioUrls / refVideoSec: the user's uploads on fal storage (reference-to-video only; GAPS_1126 #1);
 * - chainedFrame: the image just before the keyframe is the previous shot's last frame (reference-to-video; GAPS #2);
 * - returnLastFrame: ask image-to-video for the last frame too (the next shot continues from it; GAPS #2).
 */
interface RefParams { refVideoUrls?: string[]; refAudioUrls?: string[]; refVideoSec?: number; chainedFrame?: boolean; returnLastFrame?: boolean; speech?: unknown }

const isReferenceModel = (model: string) => model.includes("reference-to-video");

/**
 * ByteDance Seedance 2.0 on fal (PAID_MODELS.md).
 * - image-to-video: the keyframe is the exact first frame (identity is already in it); audio on.
 * - reference-to-video: up to 9 images (character photos, products, place, the keyframe last) named @Image1..N in the
 *   prompt, plus optional reference videos/audio (@Video1, @Audio1) from the shot's params. No first-frame lock.
 * fal has no seed input. Every submit checks the fal spend cap first (FAL_MAX_USD).
 */
export class SeedanceAdapter implements ProviderAdapter {
  readonly id: string;
  readonly capabilities: ProviderAdapter["capabilities"];
  readonly spendApp = "fal" as const;

  constructor(readonly model: string, readonly resolution: SeedanceResolution, private readonly auth: FalAuth, private readonly budget?: FalBudget) {
    this.id = `fal:${model}`;
    this.capabilities = { kind: "video", imageRefs: isReferenceModel(model) ? SEEDANCE_REF_LIMITS.images : 1, maxDurationSec: 15, audio: true, pollMs: [5000, 10000, 15000] };
  }

  get reference(): boolean {
    return isReferenceModel(this.model);
  }

  estimateCost(input: GenInput): number {
    return estimateCredits(input.nodeType, input.params);
  }

  estimateUsd(input: GenInput): number {
    const d = seedanceDims(this.resolution, aspectOf(input.width, input.height));
    // reference video seconds are billed too: the uploaded length at job time, the planned one (params.refMedia) before
    const inputVideoSec = this.reference ? refVideoSecOf(input.params) : 0;
    return seedanceUsd(this.model, d.width, d.height, secondsFor(input), { inputVideoSec });
  }

  /**
   * Gap #7: the prompt body. A planned shot clip (spec, not a bridge) gets the Seedance-shaped prompt (shared
   * modelPrompts.ts: motion only on image-to-video; frame, wardrobe, place and light on reference-to-video), with the
   * retake note and the speaking line as on Wan; anything else keeps the worker's prompt.
   */
  shapedPrompt(input: GenInput): string {
    const params = input.params as { spec?: ResolvedSpec; motionPrompt?: unknown; retakeNote?: unknown; bridge?: unknown; speech?: unknown };
    if (!shapeableSpec(params.spec) || params.bridge || input.nodeType !== "shot_video") return input.prompt;
    const body = compileSeedancePrompt(params.spec, { action: String(params.motionPrompt ?? "") || undefined, reference: this.reference, audio: !params.speech });
    return withSpeakingLine(withRetakeNote(body, params.retakeNote), input.nodeType, input.params);
  }

  /** The reference legend put before the prompt: what each @ImageN is (the keyframe is sorted last by the worker). */
  private referencePrompt(input: GenInput, images: number, videos: number, audios: number, labels?: SeedanceRef[]): string {
    const p = input.params as RefParams;
    // gap #7 legend (named people / products / places) + GAPS #2 chained frame + the shot's own spoken line (GAPS #1)
    return `${seedanceReferenceLegend(images, labels, { videos, audios, chained: !!p.chainedFrame, speech: !!p.speech })}\n\n${this.shapedPrompt(input)}`;
  }

  private references(input: GenInput) {
    const p = input.params as RefParams;
    const videos = (p.refVideoUrls ?? []).slice(0, SEEDANCE_REF_LIMITS.videos);
    const audios = (p.refAudioUrls ?? []).slice(0, SEEDANCE_REF_LIMITS.audios);
    const room = SEEDANCE_REF_LIMITS.total - videos.length - audios.length;
    // keep the LAST images when over the cap: the keyframe (planned first frame) is last
    const all = input.refImages.filter((b) => b.length > 0);
    const images = all.slice(-Math.min(SEEDANCE_REF_LIMITS.images, room));
    // the roles of the images before the keyframe (worker order); kept only when they line up with the images sent
    // a chained previous frame (GAPS #2) sits before the keyframe and has no label
    const extra = (input.params as RefParams).chainedFrame ? 1 : 0;
    const named = input.refLabels && input.refLabels.length === all.length - 1 - extra ? input.refLabels.slice(Math.max(0, input.refLabels.length - (images.length - 1 - extra))) : undefined;
    return { images, videos, audios, labels: images.length ? named : undefined };
  }

  /**
   * The exact fal request (minus the image bytes and the uploaded files' links), stored per job. Reference files are
   * named by count only (referenceVideos / referenceAudios): links are never written to job records or logs.
   */
  describeRequest(input: GenInput): Record<string, unknown> {
    const base = { model: this.model, resolution: this.resolution, duration: String(secondsFor(input)), aspect_ratio: aspectOf(input.width, input.height), generate_audio: !input.params.speech }; // a speaking shot: the user's own voice is lip-synced in afterwards
    if (!this.reference) return { ...base, prompt: this.shapedPrompt(input), ...((input.params as RefParams).returnLastFrame ? { return_last_frame: true } : {}) };
    const r = this.references(input);
    return { ...base, prompt: this.referencePrompt(input, r.images.length, r.videos.length, r.audios.length, r.labels), imageRefs: r.images.length, ...(r.videos.length ? { referenceVideos: r.videos.length } : {}), ...(r.audios.length ? { referenceAudios: r.audios.length } : {}), return_last_frame: true };
  }

  /** GAPS_1126 #1: put one of the user's files on fal storage (at job time); returns the link fal fetches. */
  upload(bytes: Buffer, contentType: string, fileName: string): Promise<string> {
    return falUpload(this.auth, bytes, contentType, fileName);
  }

  async submit(input: GenInput): Promise<{ providerJobId: string }> {
    checkFalBudget(this.budget, this.estimateUsd(input));
    const { model: _m, imageRefs: _n, referenceVideos: _v, referenceAudios: _a, ...params } = this.describeRequest(input);
    const dataUri = (b: Buffer) => `data:image/png;base64,${b.toString("base64")}`;
    let body: Record<string, unknown>;
    if (this.reference) {
      const r = this.references(input);
      if (!r.images.length && !r.videos.length) throw new PermanentError("reference-to-video needs at least one reference image or video");
      body = { ...params, image_urls: r.images.map(dataUri), ...(r.videos.length ? { video_urls: r.videos } : {}), ...(r.audios.length ? { audio_urls: r.audios } : {}) };
    } else {
      const keyframe = input.refImages[0];
      if (this.model.includes("image-to-video") && !keyframe?.length) throw new PermanentError("image-to-video needs the keyframe");
      body = { ...params, ...(keyframe?.length ? { image_url: dataUri(keyframe) } : {}) };
    }
    try {
      return { providerJobId: await falSubmit(this.auth, this.model, body) };
    } catch (err) {
      const refusal = seedanceRefusal((err as Error).message);
      if (refusal) throw new PermanentError(refusal);
      throw err;
    }
  }

  async getStatus(providerJobId: string): Promise<ProviderStatus> {
    const s = await falStatus(this.auth, providerJobId);
    if (s.status !== "COMPLETED") return { state: s.status === "IN_QUEUE" ? "queued" : "running" };
    if (s.error) return { state: "failed", error: seedanceRefusal(s.error) ?? `fal: ${s.error}` };
    let raw: unknown;
    try {
      raw = await falResult(this.auth, providerJobId);
    } catch (err) {
      const refusal = seedanceRefusal((err as Error).message);
      if (refusal) return { state: "failed", error: refusal };
      throw err;
    }
    const parsed = Result.safeParse(raw);
    if (!parsed.success) return { state: "failed", error: "fal returned no video" };
    return { state: "succeeded", outputUrl: parsed.data.video.url, ...(parsed.data.last_frame?.url ? { lastFrameUrl: parsed.data.last_frame.url } : {}) };
  }

  /** ProviderAdapter.actualUsd: the real clip's pixels x seconds (+ reference video seconds) x rate. */
  actualUsd(providerJobId: string, clip: { width: number; height: number; seconds: number }, params: Record<string, unknown>): number {
    const refSec = this.reference ? refVideoSecOf(params) : 0;
    return SeedanceAdapter.actualUsd(providerJobId, clip.width, clip.height, clip.seconds, refSec);
  }

  /** Actual cost from the real clip (fal returns no price): output pixels x seconds x rate (+ reference video seconds). */
  static actualUsd(providerJobId: string, width: number, height: number, seconds: number, inputVideoSec = 0): number {
    return seedanceUsd(parseFalJobId(providerJobId).model, width, height, seconds, { inputVideoSec });
  }

  /** gap #10 (MULTI_SHOT=1): send a multi-shot body built by fal/multiShot.ts; the fal cap is checked on the group's $. */
  async submitPrepared(body: Record<string, unknown>, usd: number): Promise<{ providerJobId: string }> {
    checkFalBudget(this.budget, usd);
    try {
      return { providerJobId: await falSubmit(this.auth, this.model, body) };
    } catch (err) {
      const refusal = seedanceRefusal((err as Error).message);
      if (refusal) throw new PermanentError(refusal);
      throw err;
    }
  }
}
