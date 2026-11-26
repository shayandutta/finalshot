import type { GenInput, ProviderAdapter, ProviderStatus } from "../types";
import { parseFalJobId } from "./queue";

/** The value route's id: one film, two fal models (hero/action shots on Seedance, the rest on Kling). */
export const FAL_MIX_ID = "fal:mix";

/**
 * Which shots earn the premium model: the film's hero shot, a real hit (a planned contact, an attack / impact beat) or
 * (Shayan 2026-11-26, Leftovers L1) a shot with a planned impossible element (`spec.surreal`: stronger big-motion
 * physics on Seedance, docs/GAPS_1126_PLAN.md #15/17). Speed alone (running, a fast camera) never does: it would put
 * most of an action film on the dear model.
 */
export function premiumShot(params: Record<string, unknown>): boolean {
  const spec = params.spec as { hero?: boolean; contact?: unknown; beat?: string; surreal?: unknown } | undefined;
  if (!spec) return false;
  return !!spec.hero || !!spec.contact || spec.beat === "attack" || spec.beat === "impact" || (Array.isArray(spec.surreal) && spec.surreal.length > 0);
}

/**
 * Shayan 2026-11-26 (Leftovers L1): a premium shot that carries the user's motion reference (params.refMedia with a
 * video) goes to Seedance REFERENCE-to-video: the uploaded video is @Video1 and the approved keyframe is the LAST
 * reference image (not a locked first frame). Every other premium shot stays image-to-video (exact first frame).
 */
export function mixReferenceShot(params: Record<string, unknown>): boolean {
  const videos = (params.refMedia as { videos?: unknown[] } | undefined)?.videos;
  return premiumShot(params) && Array.isArray(videos) && videos.length > 0;
}

export type MixRoute = "premium" | "premium reference" | "value";

/**
 * "Best value" (Shayan 2026-11-26: production level at ~$5-6 per 15-20 s film): one adapter id for the node, two models
 * underneath (three with the reference-to-video side), picked per shot from its spec. The provider job id names the real
 * model, so polling / cost always reach the adapter that made the clip, even after a restart.
 */
export class FalMixAdapter implements ProviderAdapter {
  readonly id = FAL_MIX_ID;
  readonly capabilities: ProviderAdapter["capabilities"];
  readonly spendApp = "fal" as const;

  constructor(private readonly premium: ProviderAdapter & { model: string }, private readonly value: ProviderAdapter & { model: string }, private readonly reference?: ProviderAdapter & { model: string }) {
    this.capabilities = { ...value.capabilities, maxDurationSec: Math.min(premium.capabilities.maxDurationSec ?? 15, value.capabilities.maxDurationSec ?? 15) };
  }

  route(input: Pick<GenInput, "params">): MixRoute {
    if (this.reference && mixReferenceShot(input.params)) return "premium reference";
    return premiumShot(input.params) ? "premium" : "value";
  }

  pick(input: Pick<GenInput, "params">): ProviderAdapter & { model: string } {
    const r = this.route(input);
    return r === "premium reference" ? this.reference! : r === "premium" ? this.premium : this.value;
  }

  private byJob(providerJobId: string): ProviderAdapter {
    const model = parseFalJobId(providerJobId).model;
    if (this.reference && model === this.reference.model) return this.reference;
    return model === this.premium.model ? this.premium : this.value;
  }

  estimateCost(input: GenInput): number {
    return this.pick(input).estimateCost(input);
  }
  estimateUsd(input: GenInput): number {
    return this.pick(input).estimateUsd?.(input) ?? 0;
  }
  describeRequest(input: GenInput): Record<string, unknown> {
    const a = this.pick(input);
    const r = this.route(input);
    const route = r === "premium reference"
      ? "premium reference-to-video (hero / real hit / impossible element with the user's motion reference: the video is @Video1, the approved keyframe the last reference image, not a locked first frame)"
      : r === "premium" ? "premium (hero / real hit / impossible element)" : "value";
    return { ...(a.describeRequest?.(input) ?? {}), route };
  }
  submit(input: GenInput): Promise<{ providerJobId: string }> {
    return this.pick(input).submit(input);
  }
  getStatus(providerJobId: string): Promise<ProviderStatus> {
    return this.byJob(providerJobId).getStatus(providerJobId);
  }
  actualUsd(providerJobId: string, clip: { width: number; height: number; seconds: number }, params: Record<string, unknown>): number {
    return this.byJob(providerJobId).actualUsd?.(providerJobId, clip, params) ?? 0;
  }
}
