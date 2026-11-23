import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { NetworkDownError, PermanentError, TransientError, type GenInput, type ProviderAdapter, type ProviderStatus } from "@frameloop/providers";
import { appendVeoSpend, createVeoApi, ledgerPath, premiumVideoMode, VEO_MODEL_ID, VeoClient, VeoError, veoAspect, veoDurationSec, veoVertexFromEnv, vertexCap, vertexSpentUsd } from "@frameloop/llm";
import { CANCELLED_BY_USER, compileNegative, compileVeoPrompt, withRetakeNote, type ResolvedSpec } from "@frameloop/shared";

/**
 * Part 6 premium hero: Veo 3.1 Fast as a ProviderAdapter (submit -> poll -> a file:// URL the worker downloads).
 * The provider job id carries the clip length ("veo:6:<operation name>") so a poll after a worker restart still
 * charges the right seconds.
 */
export class VeoAdapter implements ProviderAdapter {
  readonly id = VEO_MODEL_ID;
  readonly capabilities = { kind: "video" as const, imageRefs: 1, maxDurationSec: 8, audio: false, pollMs: [20_000, 10_000] };

  /** which clips this adapter makes: "hero" = the hero close-up only (Part 6), "all" = every shot video (A1) */
  constructor(private readonly client: VeoClient, private readonly outDir = join(tmpdir(), "frameloop-veo"), readonly scope: "all" | "hero" = "hero") {}

  /** What Veo gets for this shot: its own prompt from the spec (else the Wan prompt), the duration, the aspect. */
  plan(input: GenInput) {
    const params = input.params as { spec?: ResolvedSpec; motionPrompt?: unknown; retakeNote?: unknown };
    const spec = params.spec;
    const prompt = spec ? withRetakeNote(compileVeoPrompt(spec, { action: String(params.motionPrompt ?? "") || undefined }), params.retakeNote) : input.prompt;
    const negative = spec ? compileNegative(spec) : "";
    const durationSec = veoDurationSec(input.durationSec);
    const aspect = veoAspect(input.width, input.height);
    return { prompt, negative, durationSec, ...aspect };
  }

  estimateCost(): number { return 0; } // credits: priced like any clip; the $ is estimateUsd
  estimateUsd(input: GenInput): number { return this.client.estimateUsd(veoDurationSec(input.durationSec)); }

  describeRequest(input: GenInput): Record<string, unknown> {
    const p = this.plan(input);
    return { premiumHero: { provider: "vertex", veoModel: this.client.model, durationSec: p.durationSec, aspectRatio: p.aspectRatio, resolution: this.client.resolution, generateAudio: this.client.generateAudio, veoPrompt: p.prompt, ...(p.negative ? { negativePrompt: p.negative } : {}), ...(p.note ? { crop: p.note } : {}), estimateUsd: this.estimateUsd(input) } };
  }

  async submit(input: GenInput): Promise<{ providerJobId: string }> {
    const image = input.refImages[0];
    if (!image) throw new PermanentError("Veo hero clip: no keyframe image");
    const p = this.plan(input);
    try {
      const name = await this.client.submit({ image, prompt: p.prompt, ...(p.negative ? { negativePrompt: p.negative } : {}), durationSec: p.durationSec, aspectRatio: p.aspectRatio, seed: input.seed });
      return { providerJobId: `veo:${p.durationSec}:${name}` };
    } catch (err) {
      throw providerError(err);
    }
  }

  async getStatus(providerJobId: string): Promise<ProviderStatus> {
    const m = /^veo:(\d+):(.+)$/.exec(providerJobId);
    if (!m) throw new PermanentError(`not a Veo job id: ${providerJobId}`);
    let r;
    try {
      r = await this.client.poll(m[2]!, Number(m[1]));
    } catch (err) {
      throw providerError(err);
    }
    if (r.state === "running") return { state: "running" };
    if (r.state === "failed") return { state: "failed", error: r.error };
    mkdirSync(this.outDir, { recursive: true });
    const file = join(this.outDir, `${m[2]!.split("/").pop()}.mp4`);
    writeFileSync(file, r.video);
    return { state: "succeeded", outputUrl: pathToFileURL(file).href, costUsd: r.costUsd };
  }

  async cancel(): Promise<boolean> { return false; } // a Veo operation cannot be cancelled; the poll just stops
}

/** VeoError -> the worker's error classes; pause/quota errors pass through (the worker waits on them). */
function providerError(err: unknown): unknown {
  if (!(err instanceof VeoError)) return err;
  if (err.kind === "network") return new NetworkDownError(err.message, err.code);
  if (err.kind === "transient") return new VeoTransientError(err.message);
  return new PermanentError(err.message);
}
export class VeoTransientError extends TransientError {}

/**
 * The worker's Veo adapter when PREMIUM_VIDEO=all|hero (or PREMIUM_HERO=1 = hero) on the Vertex backend (else
 * undefined: everything stays on Wan).
 */
export function veoAdapterFromEnv(env: Record<string, string | undefined> = process.env): VeoAdapter | undefined {
  const mode = premiumVideoMode(env);
  const v = mode !== "off" ? veoVertexFromEnv(env) : undefined;
  if (!v) return undefined;
  const ledger = () => ledgerPath();
  const client = new VeoClient({
    api: () => createVeoApi(v),
    budget: { capUsd: vertexCap(env), spentUsd: () => vertexSpentUsd(ledger()), onSpend: (s) => appendVeoSpend(ledger(), s) },
    ...(env.VEO_MODEL ? { model: env.VEO_MODEL } : {}),
    resolution: env.VEO_RESOLUTION === "1080p" ? "1080p" : "720p",
    generateAudio: env.VEO_AUDIO === "1",
    redact: [v.apiKey ?? ""],
  });
  return new VeoAdapter(client, undefined, mode === "all" ? "all" : "hero");
}

/**
 * Which engine makes this shot video. `scope` is the worker's Veo adapter scope (undefined = no adapter):
 * "hero" = only the film's ONE hero close-up (the resolved spec's hero flag, Part 2); "all" = every shot video (A1).
 * Only in place of a Wan/Modal clip, never for a morph bridge (Wan first-last-frame). A job that already fell back to
 * Wan stays on Wan; a job that already submitted to Veo polls Veo. CLIP_RETAKE and "Retake clip" use the same route.
 */
export function premiumVideoRoute(job: { node: { type: string; modelId: string; params: unknown }; providerJobId?: string | null; request?: unknown }, scope: "all" | "hero" | undefined): { route: "veo" } | { route: "wan"; reason?: string } {
  if (job.node.type !== "shot_video") return { route: "wan" };
  const params = job.node.params as { spec?: { hero?: boolean }; bridge?: unknown };
  if (scope !== "all" && !params.spec?.hero) return { route: "wan" };
  if (job.providerJobId?.startsWith("veo:")) return { route: "veo" };
  const req = job.request as { veoFallback?: unknown } | null | undefined;
  if (req?.veoFallback) return { route: "wan", reason: "Veo failed earlier on this shot: Wan" };
  if (job.providerJobId) return { route: "wan", reason: "a Wan job is already running for this shot" };
  if (!scope) return { route: "wan", reason: "Veo off (PREMIUM_VIDEO=all|hero and GEMINI_BACKEND=vertex needed)" };
  if (params.bridge) return { route: "wan", reason: "a morph bridge is never a Veo clip" };
  if (!job.node.modelId.startsWith("modal:")) return { route: "wan", reason: `the shot's engine (${job.node.modelId}) is not Wan` };
  return { route: "veo" };
}

/** Veo failed and the shot goes to Wan once: not for a pause (cap / billing), a quota wait, the network or a cancel. */
export function veoFallsBack(err: unknown): boolean {
  const name = (err as Error)?.name ?? "";
  if (name === "VertexPausedError" || name === "VeoQuotaError" || err instanceof NetworkDownError) return false;
  if ((err as Error)?.message === CANCELLED_BY_USER) return false;
  return err instanceof PermanentError || err instanceof TransientError;
}
