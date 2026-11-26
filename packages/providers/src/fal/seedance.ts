import { aspectOf, estimateCredits, refVideoSecOf, seedanceDims, seedanceUsd, type SeedanceResolution } from "@frameloop/shared";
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

  /** The reference legend put before the prompt: what each @ImageN is (the keyframe is sorted last by the worker). */
  private referencePrompt(input: GenInput, images: number, videos: number, audios: number): string {
    const p = input.params as RefParams;
    const lines: string[] = [];
    // GAPS #2: the previous shot's last frame sits just before the keyframe (when both made it under the cap)
    const chained = !!p.chainedFrame && images >= 2;
    const own = chained ? images - 2 : images - 1; // the people / products / places images before them
    if (images === 1) lines.push("@Image1 is this shot's planned first frame: match its people, clothes, products, place and framing.");
    if (images > 1 && !chained) lines.push(`@Image1 to @Image${images - 1} show the people, products and places in this shot: keep faces, clothes and products exactly as shown. @Image${images} is this shot's planned first frame: match its framing and light.`);
    if (chained) {
      if (own > 0) lines.push(`@Image1${own > 1 ? ` to @Image${own}` : ""} show${own > 1 ? "" : "s"} the people, products and places in this shot: keep faces, clothes and products exactly as shown.`);
      lines.push(`@Image${images - 1} is the last instant of the previous shot: this shot continues that moment in the same place, with the same people, clothes and light. @Image${images} is this shot's planned first frame: match its framing and light.`);
    }
    if (videos) lines.push(`@Video1${videos > 1 ? ` to @Video${videos}` : ""}: follow the motion and performance shown.`);
    if (audios) lines.push(p.speech ? `@Audio1${audios > 1 ? ` to @Audio${audios}` : ""}: the line the person speaks in this shot; time the mouth and gestures to it.` : `@Audio1${audios > 1 ? ` to @Audio${audios}` : ""}: use this voice and sound.`);
    return `${lines.join(" ")}\n\n${input.prompt}`;
  }

  private references(input: GenInput) {
    const p = input.params as RefParams;
    const videos = (p.refVideoUrls ?? []).slice(0, SEEDANCE_REF_LIMITS.videos);
    const audios = (p.refAudioUrls ?? []).slice(0, SEEDANCE_REF_LIMITS.audios);
    const room = SEEDANCE_REF_LIMITS.total - videos.length - audios.length;
    // keep the LAST images when over the cap: the keyframe (planned first frame) is last
    const images = input.refImages.filter((b) => b.length > 0).slice(-Math.min(SEEDANCE_REF_LIMITS.images, room));
    return { images, videos, audios };
  }

  /**
   * The exact fal request (minus the image bytes and the uploaded files' links), stored per job. Reference files are
   * named by count only (referenceVideos / referenceAudios): links are never written to job records or logs.
   */
  describeRequest(input: GenInput): Record<string, unknown> {
    const base = { model: this.model, resolution: this.resolution, duration: String(secondsFor(input)), aspect_ratio: aspectOf(input.width, input.height), generate_audio: !input.params.speech }; // a speaking shot: the user's own voice is lip-synced in afterwards
    if (!this.reference) return { ...base, prompt: input.prompt, ...((input.params as RefParams).returnLastFrame ? { return_last_frame: true } : {}) };
    const r = this.references(input);
    return { ...base, prompt: this.referencePrompt(input, r.images.length, r.videos.length, r.audios.length), imageRefs: r.images.length, ...(r.videos.length ? { referenceVideos: r.videos.length } : {}), ...(r.audios.length ? { referenceAudios: r.audios.length } : {}), return_last_frame: true };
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
}
