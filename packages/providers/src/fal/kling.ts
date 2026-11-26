import { compileKlingPrompt, estimateCredits, shapeableSpec, round4, withRetakeNote, withSpeakingLine, type ResolvedSpec } from "@frameloop/shared";
import { z } from "zod";
import { PermanentError, type GenInput, type ProviderAdapter, type ProviderStatus } from "../types";
import { elementPromptLine, pickElements, type ShotElement } from "./klingElements";
import { falResult, falStatus, falSubmit, parseFalJobId, type FalAuth } from "./queue";
import { seedanceRefusal } from "./seedance";
import { checkFalBudget, type FalBudget } from "./spend";

const Result = z.object({ video: z.object({ url: z.string().url() }) }).passthrough();

/**
 * Kling image-to-video on fal (llms.txt pages read 2026-11-26). $ per second of the requested duration:
 * v3 pro: 0.112 audio off / 0.168 audio on; v2.6 pro: 0.07 / 0.14. Durations: v3 "3".."15", v2.6 "5" | "10".
 * Audio is OFF by default: our own music / effects / VO mix sits on top (and it halves the v2.6 price).
 */
export const KLING_MODELS = {
  "fal-ai/kling-video/v3/pro/image-to-video": { usdPerSec: { off: 0.112, on: 0.168 }, durations: Array.from({ length: 13 }, (_, i) => i + 3) },
  "fal-ai/kling-video/v2.6/pro/image-to-video": { usdPerSec: { off: 0.07, on: 0.14 }, durations: [5, 10] },
} as const;
export type KlingModel = keyof typeof KLING_MODELS;

/** The billed duration: the shortest allowed length that covers the shot (the editor trims the rest). */
export function klingSeconds(model: KlingModel, want: number | undefined): number {
  const d = KLING_MODELS[model].durations;
  const need = Math.max(1, Math.round(want ?? 5));
  return d.find((x) => x >= need) ?? d[d.length - 1]!;
}

export function klingUsd(model: string, seconds: number, audio = false): number {
  const m = KLING_MODELS[model as KlingModel] ?? KLING_MODELS["fal-ai/kling-video/v3/pro/image-to-video"];
  return round4(seconds * (audio ? m.usdPerSec.on : m.usdPerSec.off));
}

export class KlingAdapter implements ProviderAdapter {
  readonly id: string;
  readonly capabilities = { kind: "video" as const, imageRefs: 1, maxDurationSec: 15, audio: false, pollMs: [5000, 10000, 15000] };
  readonly spendApp = "fal" as const;

  constructor(readonly model: KlingModel, private readonly auth: FalAuth, private readonly budget?: FalBudget, private readonly audio = false) {
    this.id = `fal:${model}`;
  }

  estimateCost(input: GenInput): number {
    return estimateCredits(input.nodeType, input.params);
  }

  estimateUsd(input: GenInput): number {
    return klingUsd(this.model, klingSeconds(this.model, input.durationSec), this.audio);
  }

  /**
   * Gap #7: what Kling gets. A planned shot clip (spec, not a bridge) gets the Kling-shaped prompt and negative prompt
   * (shared modelPrompts.ts: Kling's image-to-video form), with the retake note and the speaking line as on Wan; anything
   * else keeps the worker's prompt and a negative only when the job set one.
   */
  shaped(input: GenInput): { prompt: string; negative?: string } {
    const params = input.params as { spec?: ResolvedSpec; motionPrompt?: unknown; retakeNote?: unknown; bridge?: unknown; negativePrompt?: unknown };
    const own = typeof params.negativePrompt === "string" && params.negativePrompt ? params.negativePrompt : undefined;
    if (!shapeableSpec(params.spec) || params.bridge || input.nodeType !== "shot_video") return { prompt: input.prompt, ...(own ? { negative: own } : {}) };
    const k = compileKlingPrompt(params.spec, { action: String(params.motionPrompt ?? "") || undefined });
    return { prompt: withSpeakingLine(withRetakeNote(k.prompt, params.retakeNote), input.nodeType, input.params), negative: own ?? k.negative };
  }

  /**
   * Gap #14: the shot's identity elements (params.klingElements, set by the worker at job time: links never hashed or
   * stored on the job), capped per request (main people first). v2.6 takes no elements (only v3 is documented with them).
   */
  elements(input: GenInput): ShotElement[] {
    const all = (input.params as { klingElements?: ShotElement[] }).klingElements;
    if (!Array.isArray(all) || !all.length || !this.model.includes("/v3/")) return [];
    return pickElements(all).sent;
  }

  /** The exact request minus the image bytes and the element links (elements by count and name only). */
  describeRequest(input: GenInput): Record<string, unknown> {
    const s = this.shaped(input);
    const els = this.elements(input);
    const prompt = els.length ? `${elementPromptLine(els.map((e) => e.name))} ${s.prompt}` : s.prompt;
    return { model: this.model, prompt, duration: String(klingSeconds(this.model, input.durationSec)), generate_audio: this.audio && !input.params.speech, ...(s.negative ? { negative_prompt: s.negative } : {}), ...(els.length ? { identityElements: els.length, identityElementNames: els.map((e) => e.name) } : {}) };
  }

  async submit(input: GenInput): Promise<{ providerJobId: string }> {
    checkFalBudget(this.budget, this.estimateUsd(input));
    const keyframe = input.refImages.filter((b) => b.length > 0).at(-1); // the keyframe is the last reference
    if (!keyframe) throw new PermanentError("Kling image-to-video needs the keyframe");
    const { model: _m, identityElements: _n, identityElementNames: _names, ...params } = this.describeRequest(input);
    const els = this.elements(input);
    const body = { ...params, start_image_url: `data:image/png;base64,${keyframe.toString("base64")}`, ...(els.length ? { elements: els.map((e) => e.request) } : {}) };
    try {
      return { providerJobId: await falSubmit(this.auth, this.model, body) };
    } catch (err) {
      const refusal = seedanceRefusal((err as Error).message);
      if (refusal) throw new PermanentError(refusal.replace(/^Seedance/, "Kling"));
      throw err;
    }
  }

  async getStatus(providerJobId: string): Promise<ProviderStatus> {
    const s = await falStatus(this.auth, providerJobId);
    if (s.status !== "COMPLETED") return { state: s.status === "IN_QUEUE" ? "queued" : "running" };
    if (s.error) return { state: "failed", error: seedanceRefusal(s.error)?.replace(/^Seedance/, "Kling") ?? `fal: ${s.error}` };
    const parsed = Result.safeParse(await falResult(this.auth, providerJobId));
    if (!parsed.success) return { state: "failed", error: "fal returned no video" };
    return { state: "succeeded", outputUrl: parsed.data.video.url };
  }

  /** Kling bills the REQUESTED duration (the shot's durationSec, as sent), not the returned clip's length. */
  actualUsd(providerJobId: string, clip: { seconds: number }, params: Record<string, unknown> = {}): number {
    const model = parseFalJobId(providerJobId).model as KlingModel;
    const asked = typeof params.durationSec === "number" ? params.durationSec : clip.seconds;
    return klingUsd(model, klingSeconds(model, asked), this.audio);
  }

  /** gap #10 (MULTI_SHOT=1): send a multi-shot body built by fal/multiShot.ts; the fal cap is checked on the group's $. */
  async submitPrepared(body: Record<string, unknown>, usd: number): Promise<{ providerJobId: string }> {
    checkFalBudget(this.budget, usd);
    try {
      return { providerJobId: await falSubmit(this.auth, this.model, body) };
    } catch (err) {
      const refusal = seedanceRefusal((err as Error).message);
      if (refusal) throw new PermanentError(refusal.replace(/^Seedance/, "Kling"));
      throw err;
    }
  }
}
