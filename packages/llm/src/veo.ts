// Part 6 premium hero (Shayan 2026-11-23: "Veo on for the CHECKPOINT close-up"): Veo 3.1 Fast image-to-video on
// Vertex AI for the film's ONE hero close-up. Same auth as the Gemini Vertex client (project + service-account key
// file or Vertex API key); its own location (VEO_LOCATION, default us-central1: Veo is not served from "global").
type GenAIModule = typeof import("@google/genai", { with: { "resolution-mode": "import" } });
let genai: Promise<GenAIModule> | undefined;
const loadGenAI = () => (genai ??= import("@google/genai"));
import { genAIClientOptions, vertexFromEnv } from "./gemini";
import { QuotaExceededError } from "./types";
import { isVertexBillingError, VertexPausedError } from "./vertexSpend";

/** Our modelId for the route (job.request.modelId, the ledger item). */
export const VEO_MODEL_ID = "vertex:veo-3.1-fast";
/** Vertex model id (GA). docs.cloud.google.com/vertex-ai/generative-ai/docs/models/veo/3-1-generate, read 2026-11-23. */
export const VEO_DEFAULT_MODEL = "veo-3.1-fast-generate-001";

/**
 * $ per second of generated video. Source: cloud.google.com/vertex-ai/generative-ai/pricing, "Veo" table, read
 * 2026-11-23 ("$ / 1 count", a count = one second of output video):
 *   Veo 3.1 Fast  video only : 720p $0.08, 1080p $0.10, 4k $0.25
 *   Veo 3.1 Fast  video+audio: 720p $0.10, 1080p $0.12, 4k $0.30
 *   Veo 3.1 (full, veo-3.1-generate-001), B5 hero tier, same page and date:
 *                 video only : 720p, 1080p $0.20; 4k $0.40
 *                 video+audio: 720p, 1080p $0.40; 4k $0.60
 * Audio is OFF (generateAudio false): the film has its own sound mix (Part 5), so audio would be paid and thrown away.
 */
export const VEO_PRICES: Record<string, Record<VeoResolution, { video: number; audio: number }>> = {
  "veo-3.1-fast-generate-001": { "720p": { video: 0.08, audio: 0.1 }, "1080p": { video: 0.1, audio: 0.12 } },
  "veo-3.1-generate-001": { "720p": { video: 0.2, audio: 0.4 }, "1080p": { video: 0.2, audio: 0.4 } },
};
/** Full Veo 3.1 on Vertex (GA). docs.cloud.google.com/vertex-ai/generative-ai/docs/models/veo/3-1-generate, read 2026-11-23. */
export const VEO_FULL_MODEL = "veo-3.1-generate-001";

/**
 * B5 hero tier: which Veo the film's ONE hero close-up uses. HERO_TIER=fast (default: the client's own model and
 * resolution, Veo 3.1 Fast 720p) | full (Veo 3.1, 720p) | full1080 (Veo 3.1, 1080p). OFF (fast) until Shayan's yes.
 * A 6 s hero, video only (VEO_PRICES): fast 720p $0.48, full 720p $1.20, full1080 $1.20.
 */
export type HeroTier = "fast" | "full" | "full1080";
export function heroTier(env: Record<string, string | undefined> = process.env): HeroTier {
  const v = (env.HERO_TIER ?? "").trim().toLowerCase();
  return v === "full" || v === "full1080" ? v : "fast";
}
/** The model + resolution of a tier; "fast" = the client's defaults. */
export function heroTierModel(tier: HeroTier, base: { model: string; resolution: VeoResolution }): { model: string; resolution: VeoResolution } {
  if (tier === "full") return { model: VEO_FULL_MODEL, resolution: "720p" };
  if (tier === "full1080") return { model: VEO_FULL_MODEL, resolution: "1080p" };
  return base;
}
export type VeoResolution = "720p" | "1080p";

export function veoCostUsd(model: string, seconds: number, resolution: VeoResolution, audio: boolean): number {
  // an unknown model is priced as the dearest row we know (the cap errs on the safe side)
  const row = (VEO_PRICES[model] ?? VEO_PRICES[VEO_DEFAULT_MODEL]!)[resolution] ?? VEO_PRICES[VEO_DEFAULT_MODEL]!["1080p"];
  return Math.round(seconds * (audio ? row.audio : row.video) * 1e6) / 1e6;
}

/** Veo 3.1 makes 4, 6 or 8 s clips: the shortest one that covers the shot (the editor trims), 8 s at most. */
export const VEO_DURATIONS = [4, 6, 8] as const;
export function veoDurationSec(shotSec: number | undefined): 4 | 6 | 8 {
  const s = shotSec && shotSec > 0 ? shotSec : 4;
  return VEO_DURATIONS.find((d) => d >= s) ?? 8;
}

/**
 * Veo 3.1 outputs 16:9 or 9:16 only. A portrait film gets 9:16; everything else (16:9, 4:3, 1:1, 2.39:1) is rendered 16:9
 * and the editor's scale-to-cover + centre crop (assembly/editor.ts) cuts it to the film's frame. The keyframe is
 * padded, not cropped, to Veo's aspect (resizeMode PAD) so nothing of the approved frame is lost before the crop.
 */
export function veoAspect(width: number, height: number): { aspectRatio: "16:9" | "9:16"; note?: string } {
  if (height > width) return { aspectRatio: "9:16", ...(Math.abs(height / width - 16 / 9) > 0.02 ? { note: `film ${width}x${height}: rendered 9:16, the editor centre-crops` } : {}) };
  return { aspectRatio: "16:9", ...(Math.abs(width / height - 16 / 9) > 0.02 ? { note: `film ${width}x${height}: Veo has no ${aspectName(width, height)}, rendered 16:9, the editor centre-crops` } : {}) };
}
const aspectName = (w: number, h: number) => (Math.abs(w / h - 4 / 3) < 0.02 ? "4:3" : Math.abs(w / h - 1) < 0.02 ? "1:1" : Math.abs(w / h - 2.39) < 0.03 ? "2.39:1" : `${w}:${h}`);

/** The part of the SDK the client uses (tests pass a fake; nothing real is called in tests). */
export interface VeoOperation { name?: string; done?: boolean; error?: Record<string, unknown>; response?: { generatedVideos?: { video?: { videoBytes?: string; uri?: string; mimeType?: string } }[]; raiMediaFilteredCount?: number; raiMediaFilteredReasons?: string[] } }
export interface VeoApi {
  generateVideos(params: { model: string; prompt: string; image: { imageBytes: string; mimeType: string }; config: Record<string, unknown> }): Promise<VeoOperation>;
  getVideosOperation(name: string): Promise<VeoOperation>;
  /** Item 0 (ACTION_MOTION_PLAN): the model's metadata (models.get). A free read, never a generation. Optional: older fakes still work. */
  getModel?(model: string): Promise<{ name?: string }>;
}

/** The real SDK on Vertex: the Gemini client's auth with Veo's location. */
export async function createVeoApi(v: { project: string; location: string; apiKey?: string; keyFile?: string }): Promise<VeoApi> {
  const { GoogleGenAI, GenerateVideosOperation } = await loadGenAI();
  const ai = new GoogleGenAI(genAIClientOptions({ apiKey: "", vertex: v }));
  return {
    generateVideos: (p) => ai.models.generateVideos(p as Parameters<typeof ai.models.generateVideos>[0]) as Promise<VeoOperation>,
    getVideosOperation: (name) => ai.operations.getVideosOperation({ operation: Object.assign(new GenerateVideosOperation(), { name }) }) as Promise<VeoOperation>,
    // models.get (@google/genai 2.32.0: "Fetches information about a model by name"): metadata only, no generation, no charge
    getModel: (model) => ai.models.get({ model }) as Promise<{ name?: string }>,
  };
}

/** GEMINI_BACKEND=vertex -> Veo's Vertex settings (same project + key; VEO_LOCATION, default us-central1); else undefined. */
export function veoVertexFromEnv(env: Record<string, string | undefined> = process.env, exists?: (p: string) => boolean): { project: string; location: string; apiKey?: string; keyFile?: string } | undefined {
  const v = vertexFromEnv(env, exists);
  return v ? { ...v, location: env.VEO_LOCATION || "us-central1" } : undefined;
}

/**
 * Which clips go to Veo (Quality jump A1): PREMIUM_VIDEO=all (every shot video), hero (the film's ONE hero close-up,
 * Part 6) or off (default). PREMIUM_HERO=1 still works as an alias for hero (PREMIUM_VIDEO wins when set). Needs the
 * Vertex backend; otherwise off.
 */
export type PremiumVideoMode = "all" | "hero" | "off";
export function premiumVideoMode(env: Record<string, string | undefined> = process.env): PremiumVideoMode {
  if ((env.GEMINI_BACKEND ?? "").trim().toLowerCase() !== "vertex") return "off";
  const v = (env.PREMIUM_VIDEO ?? "").trim().toLowerCase();
  if (v === "all" || v === "hero") return v;
  if (v === "off") return "off";
  return env.PREMIUM_HERO === "1" ? "hero" : "off";
}
/** Veo is on (hero or all) on the Vertex backend. */
export const premiumHeroOn = (env: Record<string, string | undefined> = process.env) => premiumVideoMode(env) !== "off";

/** Veo could not make the clip. kind "failed" (the operation failed / was filtered / came back empty) and
 * "transient" (5xx, network) are what the worker falls back to Wan for; quota and pause wait instead. */
export class VeoError extends Error {
  /** "network": our side never reached Vertex (DNS / connection): the job pauses like any provider call, no fallback.
   * "unavailable" (item 0): the model is not found / retired / closed to this project: the shot goes to Wan once. */
  constructor(readonly kind: "failed" | "transient" | "network" | "unavailable", message: string, readonly code = "") {
    super(message);
    this.name = "VeoError";
  }
}
/** Veo's request quota (429 RESOURCE_EXHAUSTED): the shot waits and tries Veo again (no Wan hand-over). */
export class VeoQuotaError extends QuotaExceededError {
  constructor(message: string, retryAfterMs = 60_000) {
    super(message, retryAfterMs);
    this.name = "VeoQuotaError";
  }
}

/**
 * Item 0 (ACTION_MOTION_PLAN; research 2026-11-25: Google shut the Gemini-API Veo 3.1 previews on 2026-10-22, the
 * Vertex GA "-001" lifecycle is NOT verified): an error that says the MODEL itself is gone or closed to us, as opposed
 * to a bad request, a refusal or an outage. 404 / NOT_FOUND, "retired", "deprecated", "shut down", "no longer
 * available", "discontinued", or a 403 / PERMISSION_DENIED that names the model, publisher or access (a billing 403 is
 * a pause, never this). Pure. NOT MEASURED: the wording a real retired Vertex model returns.
 */
export function isVeoModelUnavailable(status: number, message: string): boolean {
  if (isVertexBillingError(status, message)) return false;
  if (status === 404 || /\bNOT_FOUND\b/.test(message)) return true;
  if (/\b(retired|deprecated|decommissioned|discontinued|shut ?down|sunset)\b|no longer (available|supported|served)|model[^.]{0,80}(not found|does not exist|is not (available|supported))/i.test(message)) return true;
  return (status === 403 || /\bPERMISSION_DENIED\b/.test(message)) && /\b(model|publisher|veo|access)\b/i.test(message);
}

/** One availability probe's answer. "unknown" = the probe could not tell (no metadata call, an outage): Veo is tried. */
export interface VeoAvailability { model: string; state: "available" | "unavailable" | "unknown"; reason?: string; checkedAt: string }

/** Per process: the answer per Vertex model id (a definite answer is kept; "unknown" is asked again next time). */
const availability = new Map<string, VeoAvailability>();
/** Tests only: forget every cached probe answer. */
export function resetVeoAvailability(): void { availability.clear(); }
/** The cached answer for a model, if any (no call). */
export function cachedVeoAvailability(model: string): VeoAvailability | undefined { return availability.get(model); }
/** Mark a model unavailable from a real error (a submit that came back 404): later shots skip it with no call. */
export function markVeoUnavailable(model: string, reason: string): VeoAvailability {
  const a: VeoAvailability = { model, state: "unavailable", reason: reason.slice(0, 300), checkedAt: new Date().toISOString() };
  availability.set(model, a);
  return a;
}

export interface VeoBudget {
  capUsd: number;
  spentUsd: () => number;
  /** one ledger line per finished clip (app "vertex") */
  onSpend: (s: { item: string; costUsd: number }) => void;
}

/**
 * lastFrame (portal film item 3): Veo 3.1 first + last frame. @google/genai 2.32.0 GenerateVideosConfig.lastFrame
 * (an Image: imageBytes + mimeType), "Image to use as the last frame of generated videos. Only supported for image to
 * video use cases" (read in the installed genai.d.ts, 2026-11-23): the clip starts on `image` and ends on `lastFrame`.
 */
export interface VeoSubmit { image: Buffer; mimeType?: string; lastFrame?: Buffer; prompt: string; negativePrompt?: string; durationSec: 4 | 6 | 8; aspectRatio: "16:9" | "9:16"; seed?: number; tier?: HeroTier }
export type VeoPoll = { state: "running" } | { state: "succeeded"; video: Buffer; costUsd: number } | { state: "failed"; error: string };

/**
 * B3 (2026-11-23): Veo 3.1 "asset" reference images (up to 3 of one subject) are NOT sent. Vertex's reference mode
 * is prompt + referenceImages only, and the SDK (GenerateVideosConfig.referenceImages, @google/genai 2.32.0) says "The
 * image, video, or last_frame field are not supported" with it; our clips start from the judged keyframe (image).
 * Identity is held by the keyframe + the judge's identity lock instead (docs/IDENTITY_PLAN.md, "Batch 3").
 */
export const VEO_REFERENCE_IMAGES_WITH_FIRST_FRAME = false;

/** Submit -> poll -> bytes, with the VERTEX_MAX_USD cap, billing = pause, and one ledger line per clip. */
export class VeoClient {
  private api: Promise<VeoApi> | undefined;
  private readonly charged = new Set<string>();
  readonly model: string;
  readonly resolution: VeoResolution;
  readonly generateAudio: boolean;

  constructor(private readonly opts: { api: VeoApi | (() => Promise<VeoApi>); budget: VeoBudget; model?: string; resolution?: VeoResolution; generateAudio?: boolean; redact?: string[] }) {
    this.model = opts.model || VEO_DEFAULT_MODEL;
    this.resolution = opts.resolution ?? "720p";
    this.generateAudio = opts.generateAudio ?? false;
  }

  estimateUsd(durationSec: number, tier: HeroTier = "fast"): number {
    const t = this.tierModel(tier);
    return veoCostUsd(t.model, durationSec, t.resolution, this.generateAudio);
  }

  /** B5: the model + resolution a clip of this tier is made with ("fast" = this client's own). */
  tierModel(tier: HeroTier = "fast"): { model: string; resolution: VeoResolution } {
    return heroTierModel(tier, { model: this.model, resolution: this.resolution });
  }

  private client(): Promise<VeoApi> {
    const a = this.opts.api;
    return (this.api ??= typeof a === "function" ? a() : Promise.resolve(a));
  }

  /** The operation name. Refuses (VertexPausedError "cap") when this clip would take the spend past VERTEX_MAX_USD. */
  async submit(s: VeoSubmit): Promise<string> {
    const spent = this.opts.budget.spentUsd();
    const est = this.estimateUsd(s.durationSec, s.tier);
    const t = this.tierModel(s.tier);
    if (spent + est > this.opts.budget.capUsd) throw new VertexPausedError("cap", `$${spent.toFixed(4)} spent + $${est.toFixed(2)} for this Veo clip would pass VERTEX_MAX_USD $${this.opts.budget.capUsd}`);
    // item 0: a model known (or probed, free) to be gone is never submitted to: the shot goes to Wan once
    const av = await this.checkAvailable(t.model);
    if (av.state === "unavailable") throw new VeoError("unavailable", `Veo model ${t.model} unavailable (${av.reason ?? "not found"})`, "NOT_FOUND");
    const api = await this.client();
    try {
      const op = await api.generateVideos({
        model: t.model,
        prompt: s.prompt,
        image: { imageBytes: s.image.toString("base64"), mimeType: s.mimeType ?? "image/png" },
        config: {
          numberOfVideos: 1, durationSeconds: s.durationSec, aspectRatio: s.aspectRatio, resolution: t.resolution,
          generateAudio: this.generateAudio, personGeneration: "allow_adult", resizeMode: "PAD",
          ...(s.negativePrompt ? { negativePrompt: s.negativePrompt } : {}), ...(s.seed !== undefined ? { seed: s.seed % 4_294_967_295 } : {}),
          ...(s.lastFrame ? { lastFrame: { imageBytes: s.lastFrame.toString("base64"), mimeType: s.mimeType ?? "image/png" } } : {}),
        },
      });
      if (!op.name) throw new VeoError("failed", "Veo returned no operation name");
      return op.name;
    } catch (err) {
      throw this.classify(err, t.model);
    }
  }

  /**
   * Item 0: is this Vertex model there for us? One models.get call (metadata, free, never a generation), cached per
   * process. A not-found / retired / no-access answer is "unavailable"; any other probe error (outage, network, an API
   * without the metadata call) is "unknown" and not cached, so Veo is tried and its real error decides.
   */
  async checkAvailable(model: string = this.model): Promise<VeoAvailability> {
    const hit = availability.get(model);
    if (hit) return hit;
    const api = await this.client();
    const checkedAt = new Date().toISOString();
    if (!api.getModel) return { model, state: "unknown", reason: "no metadata call in this API", checkedAt };
    try {
      await api.getModel(model);
      const a: VeoAvailability = { model, state: "available", checkedAt };
      availability.set(model, a);
      return a;
    } catch (err) {
      const status = typeof (err as { status?: unknown }).status === "number" ? (err as { status: number }).status : 0;
      const message = this.redact(String((err as Error)?.message ?? err));
      if (isVeoModelUnavailable(status, message)) return markVeoUnavailable(model, `probe: ${status || ""} ${message}`.replace(/\s+/g, " ").trim());
      return { model, state: "unknown", reason: `probe failed: ${message.slice(0, 200)}`, checkedAt };
    }
  }

  /** One status check. A finished clip is charged once (seconds x price) and written to the ledger. */
  async poll(name: string, durationSec: number, tier: HeroTier = "fast", label?: string): Promise<VeoPoll> {
    const api = await this.client();
    let op: VeoOperation;
    try {
      op = await api.getVideosOperation(name);
    } catch (err) {
      throw this.classify(err);
    }
    if (!op.done) return { state: "running" };
    if (op.error) {
      const msg = this.redact(`Veo operation failed: ${JSON.stringify(op.error).slice(0, 400)}`);
      if (isVertexBillingError(0, msg)) throw new VertexPausedError("billing", msg.slice(0, 200));
      return { state: "failed", error: msg };
    }
    const v = op.response?.generatedVideos?.[0]?.video;
    if (!v?.videoBytes) {
      const filtered = op.response?.raiMediaFilteredCount ? `filtered by Veo's safety check (${(op.response.raiMediaFilteredReasons ?? []).join("; ").slice(0, 300)})` : v?.uri ? "Veo returned a storage URI, not bytes (no outputGcsUri is set: unexpected)" : "Veo finished without a video";
      return { state: "failed", error: filtered };
    }
    const costUsd = this.estimateUsd(durationSec, tier);
    const t = this.tierModel(tier);
    if (!this.charged.has(name)) {
      this.charged.add(name);
      this.opts.budget.onSpend({ item: `veo ${t.model} ${durationSec}s ${t.resolution}${this.generateAudio ? " +audio" : ""}${label ? ` ${label}` : ""} (${name.split("/").pop()})`, costUsd });
    }
    return { state: "succeeded", video: Buffer.from(v.videoBytes, "base64"), costUsd };
  }

  private redact(m: string): string {
    let out = m;
    for (const s of this.opts.redact ?? []) if (s) out = out.replaceAll(s, "***");
    return out;
  }

  private classify(err: unknown, model?: string): Error {
    if (err instanceof VeoError || err instanceof VertexPausedError) return err;
    const status = typeof (err as { status?: unknown }).status === "number" ? (err as { status: number }).status : 0;
    const message = this.redact(String((err as Error)?.message ?? err));
    if (isVertexBillingError(status, message)) return new VertexPausedError("billing", message.slice(0, 200));
    // item 0: the model itself is gone / closed (on submit only, where the model is named; a poll's 404 is the operation)
    if (model && isVeoModelUnavailable(status, message)) {
      markVeoUnavailable(model, `${status || ""} ${message}`.replace(/\s+/g, " ").trim());
      return new VeoError("unavailable", `Veo model ${model} unavailable (${status || ""} ${message.slice(0, 240)})`.replace(/\s+/g, " "), String(status || "NOT_FOUND"));
    }
    if (status === 429 || /RESOURCE_EXHAUSTED/.test(message)) return new VeoQuotaError(`Veo quota: ${message.slice(0, 200)}`);
    const code = String((err as { cause?: { code?: string }; code?: string })?.cause?.code ?? (err as { code?: string })?.code ?? "");
    if (!status && /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|UND_ERR_CONNECT_TIMEOUT/.test(`${code} ${message}`)) return new VeoError("network", `Veo network down: ${message.slice(0, 200)}`, code || "ENOTFOUND");
    if ((!status && /fetch failed|ECONNRESET|ETIMEDOUT|UND_ERR_|socket hang up/i.test(`${message} ${code}`)) || status >= 500) return new VeoError("transient", `Veo ${status || "network"}: ${message.slice(0, 300)}`);
    return new VeoError("failed", `Veo ${status || ""} ${message.slice(0, 300)}`.replace(/\s+/g, " "));
  }
}
