import { CloudflareImageAdapter, type CloudflareOptions } from "./cloudflare/cfImage";
import { LivingStillAdapter } from "./local/livingStill";
import { CF_VIDEO, CloudflareVideoAdapter, type CfVideoModel } from "./cloudflare/cfVideo";
import { ModalVideoAdapter, type ModalOptions } from "./modal/modalVideo";
import { ModalImageAdapter } from "./modal/modalImage";
import { ModalWanCamAdapter, type WanCamOptions } from "./modal/modalWanCam";

/** Extra Cloudflare image models (QUICKSTART_MASTERPLAN §5.10 item 6). */
export const CF_EXTRA_MODELS = ["@cf/black-forest-labs/flux-2-klein-9b", "@cf/black-forest-labs/flux-2-dev"];
import { SeedanceAdapter } from "./fal/seedance";
import type { FalBudget } from "./fal/spend";
import { KLING_MODELS, KlingAdapter, type KlingModel } from "./fal/kling";
import { FalMixAdapter } from "./fal/mix";
import { FalH3Adapter, H3Adapter, H3_MAX_I2V_MODEL, H3_MAX_R2V_MODEL, H3_TURBO_I2V_MODEL } from "./fal/h3";
import type { FalAuth } from "./fal/queue";
import { GptImageAdapter, type OpenAiOptions } from "./openai/gptImage";
import { MockImageAdapter } from "./mock/mockImage";
import { MockVideoAdapter } from "./mock/mockVideo";
import type { ProviderAdapter } from "./types";

export type ProviderMode = "mock" | "free" | "paid";

export interface PaidOptions { fal: FalAuth; draftModel: string; finalModel: string; openai: OpenAiOptions; falBudget?: FalBudget }

/** Seedance reference-to-video (the shot's people/products/place as @Image refs), registered next to draft/final. */
export const SEEDANCE_REFERENCE_MODEL = "bytedance/seedance-2.0/reference-to-video";
/** Seedance 2.0 Mini (720p ~$0.155/s, fal llms.txt 2026-11-26): selectable, quality NOT MEASURED. */
export const SEEDANCE_MINI_MODEL = "bytedance/seedance-2.0/mini/image-to-video";
/** The "best value" route's non-hero model. */
export const KLING_VALUE_MODEL: KlingModel = "fal-ai/kling-video/v3/pro/image-to-video";

/**
 * Maps a node's modelId to its adapter (SPEC §5.5). Mock adapters are always
 * registered (old projects keep working); free-tier adapters only when
 * PROVIDER_MODE=free: Cloudflare images (9a); video on the user's Modal or the living still (Kaggle removed 2026-11-26).
 */
export class ProviderRegistry {
  private readonly adapters = new Map<string, ProviderAdapter>();

  constructor(
    readonly mode: ProviderMode,
    opts: { cloudflare?: CloudflareOptions; paid?: PaidOptions; modal?: Omit<ModalOptions, "model">; wancam?: WanCamOptions; cloudflareVideo?: { imageUrl?: (png: Buffer) => Promise<string> } } = {},
  ) {
    this.register(new MockImageAdapter());
    this.register(new MockVideoAdapter());
    this.register(new LivingStillAdapter()); // ambient shots, every mode: local ffmpeg, $0
    // Budget preset: Cloudflare AI video (per-second billing, same Cloudflare token); selectable, never a default
    if (opts.cloudflare?.accountId && opts.cloudflare.apiToken) {
      for (const model of Object.keys(CF_VIDEO) as CfVideoModel[]) {
        this.register(new CloudflareVideoAdapter({ accountId: opts.cloudflare.accountId, apiToken: opts.cloudflare.apiToken, model, imageUrl: opts.cloudflareVideo?.imageUrl }));
      }
    }
    // the user's own Modal account (both bake-off models selectable; the default waits for the bake-off pick)
    if (opts.modal?.url && opts.modal.proxyKey && opts.modal.proxySecret) {
      for (const model of ["ltx2", "wan22"] as const) this.register(new ModalVideoAdapter({ ...opts.modal, model }));
      this.register(new ModalImageAdapter(opts.modal)); // keyframes without Cloudflare's daily cap (A3 step 1)
    }
    // camera-control clips (modal/frameloop_wancam.py): registered when its URL is set; the worker routes to it only
    // with WAN_CAM_ENABLED=1 (apps/worker/src/generation/wanCamRoute.ts)
    if (opts.wancam?.url && opts.wancam.proxyKey && opts.wancam.proxySecret) this.register(new ModalWanCamAdapter(opts.wancam));
    if (mode === "free" && opts.cloudflare) {
      this.register(new CloudflareImageAdapter(opts.cloudflare));
      // higher-quality Free options: selectable (bake-off, Settings), never defaults (non-commercial licences)
      for (const model of CF_EXTRA_MODELS) if (model !== opts.cloudflare.model) this.register(new CloudflareImageAdapter({ ...opts.cloudflare, model }));
    }
    // Seedance on fal (PAID_MODELS.md): registered in ANY real mode once FAL_KEY is set, so a free-mode film (Gemini
    // keyframes) can pick it per film; every submit checks the fal cap (FAL_MAX_USD). Draft = Fast 480p, final = 720p.
    if (mode !== "mock" && opts.paid?.fal.key) {
      const { fal, falBudget } = opts.paid;
      this.register(new SeedanceAdapter(opts.paid.draftModel, "480p", fal, falBudget));
      this.register(new SeedanceAdapter(opts.paid.finalModel, "720p", fal, falBudget));
      if (!this.adapters.has(`fal:${SEEDANCE_REFERENCE_MODEL}`)) this.register(new SeedanceAdapter(SEEDANCE_REFERENCE_MODEL, "720p", fal, falBudget));
      this.register(new SeedanceAdapter(SEEDANCE_MINI_MODEL, "720p", fal, falBudget));
      // Kling (value shots, audio off: our own mix) + "best value": hero / hit shots on Seedance 720p, the rest on Kling 3
      for (const model of Object.keys(KLING_MODELS) as KlingModel[]) this.register(new KlingAdapter(model, fal, falBudget));
      const premium = this.adapters.get(`fal:${opts.paid.finalModel}`) as SeedanceAdapter;
      // Leftovers L1: premium shots with the user's motion reference go to reference-to-video (mixReferenceShot)
      this.register(new FalMixAdapter(premium, this.adapters.get(`fal:${KLING_VALUE_MODEL}`) as KlingAdapter, this.adapters.get(`fal:${SEEDANCE_REFERENCE_MODEL}`) as SeedanceAdapter));
      // "Cheapest" (Shayan 2026-11-29, docs/H3_ROUTE.md): MiniMax H3 at 768P; shots with the user's references on H3 Max
      // reference-to-video, the rest on H3 Max Turbo image-to-video
      const h3 = { r2v: new H3Adapter(H3_MAX_R2V_MODEL, fal, falBudget), turbo: new H3Adapter(H3_TURBO_I2V_MODEL, fal, falBudget) };
      this.register(h3.r2v);
      this.register(h3.turbo);
      this.register(new H3Adapter(H3_MAX_I2V_MODEL, fal, falBudget));
      this.register(new FalH3Adapter(h3.r2v, h3.turbo));
    }
    // paid mode: gpt-image-2 keyframes; Cloudflare stays selectable
    if (mode === "paid" && opts.paid) this.register(new GptImageAdapter(opts.paid.openai));
    if (mode === "paid" && opts.cloudflare) this.register(new CloudflareImageAdapter(opts.cloudflare));
  }

  register(adapter: ProviderAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  get(modelId: string): ProviderAdapter {
    const adapter = this.adapters.get(modelId);
    if (!adapter) throw new Error(`no provider adapter for model "${modelId}" (PROVIDER_MODE=${this.mode})`);
    return adapter;
  }

  has(modelId: string): boolean {
    return this.adapters.has(modelId);
  }
}
