import type { GenInput, ProviderAdapter, ProviderStatus } from "../types";
import { parseFalJobId } from "./queue";

/** The value route's id: one film, two fal models (hero/action shots on Seedance, the rest on Kling). */
export const FAL_MIX_ID = "fal:mix";

/**
 * Which shots earn the premium model: the film's hero shot or a real hit (a planned contact, an attack / impact beat).
 * Speed alone (running, a fast camera) never does: it would put most of an action film on the dear model.
 */
export function premiumShot(params: Record<string, unknown>): boolean {
  const spec = params.spec as { hero?: boolean; contact?: unknown; beat?: string } | undefined;
  if (!spec) return false;
  return !!spec.hero || !!spec.contact || spec.beat === "attack" || spec.beat === "impact";
}

/**
 * "Best value" (Shayan 2026-11-26: production level at ~$5-6 per 15-20 s film): one adapter id for the node, two models
 * underneath, picked per shot from its spec. The provider job id names the real model, so polling / cost always reach
 * the adapter that made the clip, even after a restart.
 */
export class FalMixAdapter implements ProviderAdapter {
  readonly id = FAL_MIX_ID;
  readonly capabilities: ProviderAdapter["capabilities"];
  readonly spendApp = "fal" as const;

  constructor(private readonly premium: ProviderAdapter & { model: string }, private readonly value: ProviderAdapter & { model: string }) {
    this.capabilities = { ...value.capabilities, maxDurationSec: Math.min(premium.capabilities.maxDurationSec ?? 15, value.capabilities.maxDurationSec ?? 15) };
  }

  pick(input: Pick<GenInput, "params">): ProviderAdapter & { model: string } {
    return premiumShot(input.params) ? this.premium : this.value;
  }

  private byJob(providerJobId: string): ProviderAdapter {
    return parseFalJobId(providerJobId).model === this.premium.model ? this.premium : this.value;
  }

  estimateCost(input: GenInput): number {
    return this.pick(input).estimateCost(input);
  }
  estimateUsd(input: GenInput): number {
    return this.pick(input).estimateUsd?.(input) ?? 0;
  }
  describeRequest(input: GenInput): Record<string, unknown> {
    const a = this.pick(input);
    return { ...(a.describeRequest?.(input) ?? {}), route: a === this.premium ? "premium (hero / action shot)" : "value" };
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
