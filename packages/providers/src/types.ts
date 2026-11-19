import { z } from "zod";
import type { NodeType } from "@frameloop/shared";

/** Everything an image/video model needs for one generation. */
export interface GenInput {
  nodeType: NodeType;
  prompt: string;
  seed: number;
  width: number;
  height: number;
  durationSec?: number;
  /** parent outputs used as references (character sheets, location, keyframe) */
  refImages: Buffer[];
  params: Record<string, unknown>;
}

/** Provider responses are external input, so they are validated too (SPEC §13.5). */
export const ProviderStatusSchema = z.object({
  state: z.enum(["queued", "running", "succeeded", "failed"]),
  outputUrl: z.string().optional(),
  error: z.string().optional(),
  costUsd: z.number().optional(), // actual cost when the provider reports it
});
export type ProviderStatus = z.infer<typeof ProviderStatusSchema>;

/** SPEC §5.5. The core code only ever talks to this interface. */
export interface ProviderAdapter {
  id: string;
  capabilities: { kind: "image" | "video"; imageRefs: number; maxDurationSec?: number; audio?: boolean; batch?: boolean; pollMs?: number[] };
  estimateCost(input: GenInput): number;
  /** Paid providers: USD estimate before the call (budget caps). Free/mock: undefined = $0. */
  estimateUsd?(input: GenInput): number;
  /** The exact request a job sends (model id, prompt, params), stored so a shot can be re-run. */
  describeRequest?(input: GenInput): Record<string, unknown>;
  submit(input: GenInput): Promise<{ providerJobId: string }>;
  getStatus(providerJobId: string): Promise<ProviderStatus>;
}

/** Worth retrying: timeouts, 5xx, network blips. */
export class TransientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransientError";
  }
}

/** Retrying will not help: bad input, content refused, unknown job. */
export class PermanentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentError";
  }
}

/** A free-tier quota or our own daily budget is used up. The job waits ("waiting_quota") and resumes later. */
export class ProviderQuotaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderQuotaError";
  }
}
