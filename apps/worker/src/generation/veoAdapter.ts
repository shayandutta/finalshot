import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { NetworkDownError, PermanentError, TransientError, type FirstLastFrameInput, type GenInput, type ProviderAdapter, type ProviderStatus } from "@frameloop/providers";
import { appendVeoSpend, createVeoApi, heroTier, ledgerPath, type HeroTier, premiumVideoMode, VEO_MODEL_ID, VeoClient, VeoError, veoAspect, veoDurationSec, veoVertexFromEnv, vertexCap, vertexSpentUsd } from "@frameloop/llm";
import { CANCELLED_BY_USER, compileNegative, compileVeoPrompt, renderRouteFor, veoAvailable, withRetakeNote, type ResolvedSpec } from "@frameloop/shared";

/** What the Veo route reads from a shot's resolved spec: the hero flag and the workflow (style + look). */
type VeoSpec = { hero?: boolean; style?: string; look?: string };

/**
 * Part 6 premium hero: Veo 3.1 Fast as a ProviderAdapter (submit -> poll -> a file:// URL the worker downloads).
 * The provider job id carries the clip length ("veo:6:<operation name>") so a poll after a worker restart still
 * charges the right seconds.
 */
export class VeoAdapter implements ProviderAdapter {
  readonly id = VEO_MODEL_ID;
  readonly capabilities = { kind: "video" as const, imageRefs: 1, maxDurationSec: 8, audio: false, pollMs: [20_000, 10_000] };

  /** which clips this adapter makes: "hero" = the hero close-up only (Part 6), "all" = every shot video (A1) */
  /** tierOf: the per-clip tier from the shot's workflow route (WORKFLOWS_PLAN Phase 2); without it, the B5 rule below */
  constructor(private readonly client: VeoClient, private readonly outDir = join(tmpdir(), "frameloop-veo"), readonly scope: "all" | "hero" = "hero", readonly heroTier: HeroTier = "fast", private readonly tierOf?: (spec: VeoSpec) => HeroTier) {}

  /** B5: the hero close-up uses HERO_TIER (fast | full | full1080); every other Veo clip stays on the client's own (Fast). */
  tierFor(input: GenInput): HeroTier {
    const spec = (input.params as { spec?: VeoSpec }).spec;
    if (spec && this.tierOf) return this.tierOf(spec);
    return spec?.hero ? this.heroTier : "fast";
  }

  /** What Veo gets for this shot: its own prompt from the spec (else the Wan prompt), the duration, the aspect. */
  plan(input: GenInput) {
    const params = input.params as { spec?: ResolvedSpec; motionPrompt?: unknown; retakeNote?: unknown };
    const spec = params.spec;
    const prompt = spec ? withRetakeNote(compileVeoPrompt(spec, { action: String(params.motionPrompt ?? "") || undefined }), params.retakeNote) : input.prompt;
    const negative = spec ? compileNegative(spec) : "";
    const durationSec = veoDurationSec(input.durationSec);
    const aspect = veoAspect(input.width, input.height);
    return { prompt, negative, durationSec, tier: this.tierFor(input), ...aspect };
  }

  estimateCost(): number { return 0; } // credits: priced like any clip; the $ is estimateUsd
  estimateUsd(input: GenInput): number { return this.client.estimateUsd(veoDurationSec(input.durationSec), this.tierFor(input)); }

  describeRequest(input: GenInput): Record<string, unknown> {
    const p = this.plan(input);
    const t = this.client.tierModel(p.tier);
    return { premiumHero: { provider: "vertex", veoModel: t.model, ...(p.tier !== "fast" ? { heroTier: p.tier } : {}), durationSec: p.durationSec, aspectRatio: p.aspectRatio, resolution: t.resolution, generateAudio: this.client.generateAudio, veoPrompt: p.prompt, ...(p.negative ? { negativePrompt: p.negative } : {}), ...(p.note ? { crop: p.note } : {}), estimateUsd: this.estimateUsd(input) } };
  }

  async submit(input: GenInput): Promise<{ providerJobId: string }> {
    const image = input.refImages[0];
    if (!image) throw new PermanentError("Veo hero clip: no keyframe image");
    const p = this.plan(input);
    try {
      const name = await this.client.submit({ image, prompt: p.prompt, ...(p.negative ? { negativePrompt: p.negative } : {}), durationSec: p.durationSec, aspectRatio: p.aspectRatio, seed: input.seed, ...(p.tier !== "fast" ? { tier: p.tier } : {}) });
      // the tier rides in the job id (like the seconds) so a poll after a restart charges the right price
      return { providerJobId: p.tier !== "fast" ? `veo:${p.durationSec}:${p.tier}:${name}` : `veo:${p.durationSec}:${name}` };
    } catch (err) {
      throw providerError(err);
    }
  }

  /**
   * Portal film item 3: a bridge clip on Veo 3.1 first + last frame (PREMIUM_VIDEO=all): starts on A's last frame,
   * ends on B's keyframe (config.lastFrame). Veo makes 4 s (its shortest); the editor keeps up to 4 s of a world swap,
   * 2 s of a morph. The "flf" marker rides in the job id so the ledger line says it was a bridge.
   */
  async submitFirstLastFrame(input: FirstLastFrameInput): Promise<{ providerJobId: string }> {
    const durationSec = veoDurationSec(input.durationSec);
    const aspect = veoAspect(input.width, input.height);
    const tier = input.tier ?? "fast";
    try {
      const name = await this.client.submit({ image: input.first, lastFrame: input.last, prompt: input.prompt, ...(input.negativePrompt ? { negativePrompt: input.negativePrompt } : {}), durationSec, aspectRatio: aspect.aspectRatio, seed: input.seed, ...(tier !== "fast" ? { tier } : {}) });
      // the tier rides in the job id before the flf marker, so a poll after a restart charges the right price
      return { providerJobId: tier !== "fast" ? `veo:${durationSec}:${tier}:flf:${name}` : `veo:${durationSec}:flf:${name}` };
    } catch (err) {
      throw providerError(err);
    }
  }

  /** What a bridge request sends (for the job record): first + last frame, the prompt, 4 s, its estimate. */
  describeFirstLastFrame(input: FirstLastFrameInput): Record<string, unknown> {
    const durationSec = veoDurationSec(input.durationSec);
    const t = this.client.tierModel(input.tier ?? "fast");
    return { premiumBridge: { ...(input.negativePrompt ? { negativePrompt: input.negativePrompt } : {}), ...(input.tier && input.tier !== "fast" ? { tier: input.tier } : {}), provider: "vertex", veoModel: t.model, firstAndLastFrame: true, durationSec, aspectRatio: veoAspect(input.width, input.height).aspectRatio, resolution: t.resolution, veoPrompt: input.prompt, estimateUsd: this.client.estimateUsd(durationSec, input.tier ?? "fast") } };
  }

  async getStatus(providerJobId: string): Promise<ProviderStatus> {
    const m = /^veo:(\d+):(?:(full1080|full):)?(?:(flf):)?(.+)$/.exec(providerJobId);
    if (!m) throw new PermanentError(`not a Veo job id: ${providerJobId}`);
    const name = m[4]!;
    let r;
    try {
      r = await this.client.poll(name, Number(m[1]), (m[2] as HeroTier | undefined) ?? "fast", m[3] ? "first+last frame bridge" : undefined);
    } catch (err) {
      throw providerError(err);
    }
    if (r.state === "running") return { state: "running" };
    if (r.state === "failed") return { state: "failed", error: r.error };
    mkdirSync(this.outDir, { recursive: true });
    const file = join(this.outDir, `${name.split("/").pop()}.mp4`);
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
  if (err.kind === "unavailable") return new VeoUnavailableError(err.message);
  return new PermanentError(err.message);
}
export class VeoTransientError extends TransientError {}
/** Item 0: the Veo model is not found / retired / closed to this project (probe or submit). Falls back to Wan once. */
export class VeoUnavailableError extends PermanentError {
  constructor(message: string) {
    super(message);
    this.name = "VeoUnavailableError";
  }
}

/** Item 0: what the job record says about a Veo -> Wan fallback (request.veoFallback). `unavailable` = the model is gone. */
export function veoFallbackRecord(err: unknown, at = new Date()): { reason: string; at: string; unavailable?: true } {
  const reason = String((err as Error)?.message ?? err).slice(0, 300);
  return { reason, at: at.toISOString(), ...(err instanceof VeoUnavailableError || (err as Error)?.name === "VeoUnavailableError" ? { unavailable: true as const } : {}) };
}

/**
 * The worker's Veo adapter on the Vertex backend, unless PREMIUM_VIDEO=off (the kill-switch). WORKFLOWS_PLAN Phase 2:
 * WHICH clips go to Veo is decided per job from the shot's workflow preset with the env overrides (renderRouteFor), so
 * the adapter exists whenever Veo can run; its own scope is only the env's (PREMIUM_VIDEO=all|hero, PREMIUM_HERO=1) for
 * logs. No Vertex backend = undefined: everything stays on Wan, whatever the preset says.
 */
export function veoAdapterFromEnv(env: Record<string, string | undefined> = process.env): VeoAdapter | undefined {
  const mode = premiumVideoMode(env);
  const killed = (env.PREMIUM_VIDEO ?? "").trim().toLowerCase() === "off";
  const v = veoAvailable(env) && !killed ? veoVertexFromEnv(env) : undefined;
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
  // the tier per clip follows the same route (HERO_TIER set = it wins; else the preset's hero / shot tier)
  const tierOf = (spec: VeoSpec) => { const r = renderRouteFor(spec, env); return spec.hero ? r.heroTier : r.shotTier; };
  return new VeoAdapter(client, undefined, mode === "all" ? "all" : "hero", heroTier(env), tierOf);
}

/**
 * Which engine makes this shot video. `scope` is the worker's Veo adapter scope (undefined = no adapter):
 * "hero" = only the film's ONE hero close-up (the resolved spec's hero flag, Part 2); "all" = every shot video (A1).
 * Only in place of a Wan/Modal clip; a bridge (morph / world swap) goes to Veo first + last frame with "all" only (else
 * Wan first-last-frame). A job that already fell back to
 * Wan stays on Wan; a job that already submitted to Veo polls Veo. CLIP_RETAKE and "Retake clip" use the same route.
 */
export function premiumVideoRoute(job: { node: { type: string; modelId: string; params: unknown }; providerJobId?: string | null; request?: unknown }, scope: "all" | "hero" | undefined, opts: { veoBridges?: boolean } = {}): { route: "veo" } | { route: "wan"; reason?: string } {
  if (job.node.type !== "shot_video") return { route: "wan" };
  const params = job.node.params as { spec?: { hero?: boolean }; bridge?: unknown };
  // a bridge goes to Veo first + last frame with the "all" scope, or when the shot's preset asks for Veo bridges
  // (veoBridges: the transition preset's world switch, WORKFLOWS_PLAN §4c)
  const bridgeOnVeo = !!params.bridge && (scope === "all" || !!opts.veoBridges);
  if (params.bridge && !bridgeOnVeo) return { route: "wan", reason: "a bridge goes to Veo only with PREMIUM_VIDEO=all or a preset with Veo bridges: Wan first-last-frame" };
  if (!params.bridge && scope !== "all" && !params.spec?.hero) return { route: "wan" };
  if (job.providerJobId?.startsWith("veo:")) return { route: "veo" };
  const req = job.request as { veoFallback?: unknown } | null | undefined;
  if (req?.veoFallback) return { route: "wan", reason: "Veo failed earlier on this shot: Wan" };
  if (job.providerJobId) return { route: "wan", reason: "a Wan job is already running for this shot" };
  if (!scope && !bridgeOnVeo) return { route: "wan", reason: "Veo off (the preset or PREMIUM_VIDEO=all|hero, and GEMINI_BACKEND=vertex needed)" };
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

/**
 * WORKFLOWS_PLAN Phase 2: this job's Veo scope from its shot's workflow route (renderRouteFor: the preset + the env
 * overrides), the same call the API's estimate makes. A bridge has no spec of its own: it routes by the next shot's
 * keyframe (its shot_keyframe parent), so no new param (no hash change) is needed. No adapter = no Veo.
 */
export function veoScopeForJob(node: { type: string; params: unknown }, parents: { type: string; params: unknown }[], hasAdapter: boolean, env: Record<string, string | undefined> = process.env): { scope: "all" | "hero" | undefined; veoBridges: boolean } {
  if (!hasAdapter || node.type !== "shot_video") return { scope: undefined, veoBridges: false };
  const p = node.params as { spec?: VeoSpec; bridge?: unknown };
  const spec = p.spec ?? (p.bridge ? (parents.find((x) => x.type === "shot_keyframe")?.params as { spec?: VeoSpec } | undefined)?.spec : undefined);
  const r = renderRouteFor(spec, env);
  return { scope: r.veo === "off" ? undefined : r.veo, veoBridges: r.bridges === "veo" };
}
