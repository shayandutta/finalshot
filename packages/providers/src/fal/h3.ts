import { aspectOf, compileH3Prompt, estimateCredits, H3_MAX_I2V_MODEL, H3_MAX_R2V_MODEL, H3_TURBO_I2V_MODEL, h3ReferenceLegend, h3RefTokens, h3Seconds, h3Usd, refVideoSecOf, shapeableSpec, withRetakeNote, withSpeakingLine, type H3Resolution, type ResolvedSpec, type SeedanceRef } from "@frameloop/shared";
import { z } from "zod";
import { PermanentError, type GenInput, type ProviderAdapter, type ProviderStatus } from "../types";
import { falResult, falStatus, falSubmit, parseFalJobId, type FalAuth } from "./queue";
import { seedanceRefusal } from "./seedance";
import { checkFalBudget, type FalBudget } from "./spend";
import { falUpload } from "./storage";

export { H3_MAX_I2V_MODEL, H3_MAX_R2V_MODEL, H3_TURBO_I2V_MODEL };
export type H3Model = typeof H3_MAX_I2V_MODEL | typeof H3_MAX_R2V_MODEL | typeof H3_TURBO_I2V_MODEL;

/** The cheap route's id (Shayan 2026-11-29): per shot, the user's references -> H3 Max r2v, else H3 Max Turbo i2v. */
export const FAL_H3_ID = "fal:h3";

/**
 * fal limits (r2v llms.txt, read 2026-11-29): reference images + videos + audio <= 12 files; videos 2-15 s each,
 * combined <= 15 s. We send no reference audio (a speaking shot's voice is lip-synced afterwards, as on Kling).
 */
export const H3_REF_LIMITS = { total: 12, videos: 3 } as const;

// the output schema (llms.txt): video + seed + expanded_prompt + reference_tokens (r2v) + timings; NO last frame
const Result = z.object({ video: z.object({ url: z.string().url() }), reference_tokens: z.number().int().nonnegative().nullish() }).passthrough();

/** Job-time params (set by the worker, never on node params): uploaded reference videos (r2v), a chained frame. */
interface RefParams { refVideoUrls?: string[]; refVideoSec?: number; chainedFrame?: boolean }

const isReference = (model: string) => model === H3_MAX_R2V_MODEL;
const dataUri = (b: Buffer) => `data:image/png;base64,${b.toString("base64")}`; // UNVERIFIED for H3 (fal documents URLs)

/** fal / MiniMax refusals (content rules): a clear message, never a paid retry (the Seedance wording, renamed). */
export function h3Refusal(message: string): string | undefined {
  return seedanceRefusal(message)?.replace(/^Seedance/, "MiniMax H3");
}

/**
 * MiniMax H3 Max (image-to-video, reference-to-video) and H3 Max Turbo (image-to-video) on fal (docs/H3_ROUTE.md).
 * - image-to-video: the keyframe is the exact first frame (`image_url`); prompt = the motion + what stays as in the still.
 * - reference-to-video: the keyframe is STILL the first frame (`image_url`: H3 r2v takes one, unlike Seedance), and the
 *   shot's people / products / place (+ a chained previous frame) go in `reference_image_urls`, named "Image 1..N" in
 *   the prompt; the user's motion video segment goes in `reference_video_urls` ("Video 1").
 * Billed per requested second (+ reference tokens past 4,096 on r2v). H3 always makes sound (no switch). No last frame
 * is returned: the next shot's chained frame is cut from the clip (chainFrame.ts' ffmpeg path). Every submit checks
 * the fal cap first (FAL_MAX_USD).
 */
export class H3Adapter implements ProviderAdapter {
  readonly id: string;
  readonly capabilities: ProviderAdapter["capabilities"];
  readonly spendApp = "fal" as const;
  /** reference tokens fal reported per finished request (getStatus -> actualUsd, same process); a restart = the estimate */
  private readonly reportedTokens = new Map<string, number>();

  constructor(readonly model: H3Model, private readonly auth: FalAuth, private readonly budget?: FalBudget, readonly resolution: H3Resolution = "768P") {
    this.id = `fal:${model}`;
    this.capabilities = { kind: "video", imageRefs: isReference(model) ? H3_REF_LIMITS.total : 1, maxDurationSec: 15, audio: true, pollMs: [5000, 10000, 15000] };
  }

  get reference(): boolean {
    return isReference(this.model);
  }

  estimateCost(input: GenInput): number {
    return estimateCredits(input.nodeType, input.params);
  }

  /** The reference images + videos one r2v request sends (the keyframe, last in refImages, is the first frame instead). */
  private references(input: GenInput) {
    const p = input.params as RefParams;
    const videos = (p.refVideoUrls ?? []).slice(0, H3_REF_LIMITS.videos);
    const all = input.refImages.filter((b) => b.length > 0);
    const keyframe = all.at(-1);
    const before = all.slice(0, -1);
    // keep the LAST ones when over the cap: a chained frame sits just before the keyframe
    const images = before.slice(-Math.max(0, H3_REF_LIMITS.total - videos.length));
    const extra = p.chainedFrame ? 1 : 0;
    const named = input.refLabels && input.refLabels.length === before.length - extra ? input.refLabels.slice(Math.max(0, input.refLabels.length - (images.length - extra))) : undefined;
    return { keyframe, images, videos, labels: images.length ? named : undefined };
  }

  /** Planned image refs before the job has them (API estimate: refImages are empty buffers): the node's userRefs. */
  private plannedImageRefs(input: GenInput): number {
    const sent = Math.max(0, input.refImages.filter((b) => b.length > 0).length - 1);
    if (sent) return sent;
    const planned = (input.params as { userRefs?: string[] }).userRefs;
    return Array.isArray(planned) ? planned.filter((k) => k !== "video").length : 0;
  }

  private refTokensEstimate(input: GenInput): number {
    if (!this.reference) return 0;
    return h3RefTokens({ images: Math.min(H3_REF_LIMITS.total, this.plannedImageRefs(input)), startFrame: true, videoSec: refVideoSecOf(input.params), aspect: aspectOf(input.width, input.height) });
  }

  estimateUsd(input: GenInput): number {
    return h3Usd(this.model, this.resolution, h3Seconds(input.durationSec), this.refTokensEstimate(input));
  }

  /** The prompt body: a planned shot clip gets the H3-shaped prompt (modelPrompts.ts), else the worker's prompt. */
  shapedPrompt(input: GenInput): string {
    const params = input.params as { spec?: ResolvedSpec; motionPrompt?: unknown; retakeNote?: unknown; bridge?: unknown };
    if (!shapeableSpec(params.spec) || params.bridge || input.nodeType !== "shot_video") return input.prompt;
    const body = compileH3Prompt(params.spec, { action: String(params.motionPrompt ?? "") || undefined, reference: this.reference });
    return withSpeakingLine(withRetakeNote(body, params.retakeNote), input.nodeType, input.params);
  }

  /** The exact fal request minus image bytes and uploaded links (references by count only). */
  describeRequest(input: GenInput): Record<string, unknown> {
    const base = { model: this.model, duration: h3Seconds(input.durationSec), resolution: this.resolution, prompt_expansion_mode: "disabled", seed: input.seed };
    if (!this.reference) return { ...base, prompt: this.shapedPrompt(input) };
    const r = this.references(input);
    const legend = h3ReferenceLegend(r.images.length, r.labels as SeedanceRef[] | undefined, { videos: r.videos.length, chained: !!(input.params as RefParams).chainedFrame });
    return { ...base, prompt: `${legend}\n\n${this.shapedPrompt(input)}`, imageRefs: r.images.length, ...(r.videos.length ? { referenceVideos: r.videos.length } : {}) };
  }

  /** Put one of the user's files on fal storage (job time); returns the link fal fetches. */
  upload(bytes: Buffer, contentType: string, fileName: string): Promise<string> {
    return falUpload(this.auth, bytes, contentType, fileName);
  }

  async submit(input: GenInput): Promise<{ providerJobId: string }> {
    checkFalBudget(this.budget, this.estimateUsd(input));
    const { model: _m, imageRefs: _n, referenceVideos: _v, ...params } = this.describeRequest(input);
    let body: Record<string, unknown>;
    if (this.reference) {
      const r = this.references(input);
      if (!r.keyframe) throw new PermanentError("H3 reference-to-video needs the keyframe (the first frame)");
      if (!r.images.length && !r.videos.length) throw new PermanentError("H3 reference-to-video needs at least one reference image or video");
      body = { ...params, image_url: dataUri(r.keyframe), ...(r.images.length ? { reference_image_urls: r.images.map(dataUri) } : {}), ...(r.videos.length ? { reference_video_urls: r.videos } : {}) };
    } else {
      const keyframe = input.refImages.filter((b) => b.length > 0).at(-1); // the keyframe (or the chained start image) is last
      if (!keyframe) throw new PermanentError("H3 image-to-video needs the keyframe");
      body = { ...params, image_url: dataUri(keyframe) };
    }
    try {
      return { providerJobId: await falSubmit(this.auth, this.model, body) };
    } catch (err) {
      const refusal = h3Refusal((err as Error).message);
      if (refusal) throw new PermanentError(refusal);
      throw err;
    }
  }

  async getStatus(providerJobId: string): Promise<ProviderStatus> {
    const s = await falStatus(this.auth, providerJobId);
    if (s.status !== "COMPLETED") return { state: s.status === "IN_QUEUE" ? "queued" : "running" };
    if (s.error) return { state: "failed", error: h3Refusal(s.error) ?? `fal: ${s.error}` };
    let raw: unknown;
    try {
      raw = await falResult(this.auth, providerJobId);
    } catch (err) {
      const refusal = h3Refusal((err as Error).message);
      if (refusal) return { state: "failed", error: refusal };
      throw err;
    }
    const parsed = Result.safeParse(raw);
    if (!parsed.success) return { state: "failed", error: "fal returned no video" };
    if (typeof parsed.data.reference_tokens === "number") this.reportedTokens.set(providerJobId, parsed.data.reference_tokens);
    // no costUsd here on purpose: the worker then costs the clip with actualUsd and writes the fal ledger line
    return { state: "succeeded", outputUrl: parsed.data.video.url };
  }

  /**
   * H3 bills the REQUESTED duration at the requested resolution (not the returned clip's length, which may run ~0.7 s
   * longer), + r2v reference tokens past 4,096 (fal's reported count when this process saw the result, else the estimate).
   */
  actualUsd(providerJobId: string, clip: { width: number; height: number; seconds: number }, params: Record<string, unknown> = {}): number {
    const model = parseFalJobId(providerJobId).model;
    const asked = typeof params.durationSec === "number" ? params.durationSec : clip.seconds;
    const tokens = this.reportedTokens.get(providerJobId) ?? (isReference(model) ? h3RefTokens({ images: Array.isArray(params.userRefs) ? (params.userRefs as string[]).filter((k) => k !== "video").length : 0, startFrame: true, videoSec: refVideoSecOf(params), aspect: aspectOf(clip.width, clip.height) }) : 0);
    this.reportedTokens.delete(providerJobId);
    return h3Usd(model, this.resolution, h3Seconds(asked), tokens);
  }

  /** The spend ledger's source for this adapter's lines (CLAUDE.md: every number names its source). */
  ledgerSource(): string {
    return `requested seconds x H3_USD_PER_SEC[${this.resolution}] (+ reference tokens past 4,096 x $0.02/1k) (packages/shared/src/pricing.ts; fal llms.txt, read 2026-11-29)`;
  }
}

/** Does this shot carry the user's own references? (node param `userRefs`, set by the API from shotUserRefs) */
export function h3ReferenceShot(params: Record<string, unknown>): boolean {
  const refs = params.userRefs;
  return Array.isArray(refs) && refs.length > 0;
}

export type H3Route = "reference" | "turbo";

/**
 * "Cheapest" (fal:h3): one adapter id for the node, two fal endpoints underneath, picked per shot from its params:
 * the user's references (photos, Library actors, products, a place photo, a motion video) -> H3 Max reference-to-video;
 * a prompt-only shot -> H3 Max Turbo image-to-video from our keyframe (half price). The provider job id names the real
 * model, so polling / cost reach the adapter that made the clip, even after a restart. An endpoint error fails the job
 * as on every fal route: never a silent swap to the other endpoint.
 */
export class FalH3Adapter implements ProviderAdapter {
  readonly id = FAL_H3_ID;
  readonly capabilities: ProviderAdapter["capabilities"];
  readonly spendApp = "fal" as const;

  constructor(private readonly reference: H3Adapter, private readonly turbo: H3Adapter) {
    this.capabilities = { ...turbo.capabilities, maxDurationSec: 15 };
  }

  route(input: Pick<GenInput, "params">): H3Route {
    return h3ReferenceShot(input.params) ? "reference" : "turbo";
  }

  pick(input: Pick<GenInput, "params">): H3Adapter {
    return this.route(input) === "reference" ? this.reference : this.turbo;
  }

  private byJob(providerJobId: string): H3Adapter {
    return parseFalJobId(providerJobId).model === this.reference.model ? this.reference : this.turbo;
  }

  estimateCost(input: GenInput): number {
    return this.pick(input).estimateCost(input);
  }
  estimateUsd(input: GenInput): number {
    return this.pick(input).estimateUsd(input);
  }
  describeRequest(input: GenInput): Record<string, unknown> {
    const r = this.route(input);
    return { ...this.pick(input).describeRequest(input), route: r === "reference" ? "H3 Max reference-to-video (the shot carries the user's references; the keyframe stays the first frame)" : "H3 Max Turbo image-to-video (prompt-only shot from our keyframe)" };
  }
  submit(input: GenInput): Promise<{ providerJobId: string }> {
    return this.pick(input).submit(input);
  }
  getStatus(providerJobId: string): Promise<ProviderStatus> {
    return this.byJob(providerJobId).getStatus(providerJobId);
  }
  actualUsd(providerJobId: string, clip: { width: number; height: number; seconds: number }, params: Record<string, unknown>): number {
    return this.byJob(providerJobId).actualUsd(providerJobId, clip, params);
  }
  ledgerSource(): string {
    return this.turbo.ledgerSource();
  }
}
