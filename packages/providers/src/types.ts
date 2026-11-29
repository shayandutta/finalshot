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
  /**
   * Gap #7 (Seedance reference-to-video): what each reference image before the keyframe shows, in send order (never in
   * params: params are hashed). The adapter names them @Image1..N in the prompt; absent = a generic legend.
   */
  refLabels?: { kind: string; name: string }[];
}

/** Provider responses are external input, so they are validated too (SPEC §13.5). */
export const ProviderStatusSchema = z.object({
  state: z.enum(["queued", "running", "succeeded", "failed"]),
  outputUrl: z.string().optional(),
  error: z.string().optional(),
  costUsd: z.number().optional(), // actual cost when the provider reports it
  lastFrameUrl: z.string().optional(), // GAPS_1126 #2: the clip's last frame as an image, when the provider returns one (Seedance)
});
export type ProviderStatus = z.infer<typeof ProviderStatusSchema>;

/** SPEC §5.5. The core code only ever talks to this interface. */
export interface ProviderAdapter {
  id: string;
  capabilities: { kind: "image" | "video"; imageRefs: number; maxDurationSec?: number; audio?: boolean; pollMs?: number[] };
  estimateCost(input: GenInput): number;
  /** Paid providers: USD estimate before the call (budget caps). Free/mock: undefined = $0. */
  estimateUsd?(input: GenInput): number;
  /** The exact request a job sends (model id, prompt, params), stored so a shot can be re-run. */
  describeRequest?(input: GenInput): Record<string, unknown>;
  submit(input: GenInput): Promise<{ providerJobId: string }>;
  getStatus(providerJobId: string): Promise<ProviderStatus>;
  /** "Cancel film" (Part D): stop a submitted job at the provider. true = the provider confirmed it; never throws. */
  cancel?(providerJobId: string): Promise<boolean>;
  /**
   * Part 3 morph: a 1-2 s bridge clip from `first` (shot A's last frame) to `last` (shot B's first frame). Only video
   * adapters with first-last-frame support implement it (Wan FLF: stub, NOT deployed; Veo FLF: Part 6).
   */
  submitFirstLastFrame?(input: FirstLastFrameInput): Promise<{ providerJobId: string }>;
  /** What a first-last-frame bridge request sends (for the job record; the frames themselves are not described). */
  describeFirstLastFrame?(input: FirstLastFrameInput): Record<string, unknown>;
  /**
   * Paid per-second providers that return no price (fal): the real cost from the finished clip. `spendApp` names the
   * spend-ledger app the worker writes one line to per clip ("fal" lines feed the FAL_MAX_USD cap).
   */
  actualUsd?(providerJobId: string, clip: { width: number; height: number; seconds: number }, params: Record<string, unknown>): number;
  spendApp?: "fal";
  /** The spend ledger line's `source` for this adapter's clips (absent: the ledger's default wording). */
  ledgerSource?(): string;
}

/** Part 3 morph bridge request: the two frames to join (GenInput.refImages is unused). */
export interface FirstLastFrameInput extends GenInput {
  first: Buffer; // the frame the bridge starts on (A's last frame as cut)
  last: Buffer; // the frame it ends on (B's first frame: its keyframe)
  /** what must not appear (Veo negativePrompt); the transition film's bridge sets it (WORKFLOWS_PLAN §4c) */
  negativePrompt?: string;
  /** the Veo tier of the bridge (the transition preset: full); default fast */
  tier?: "fast" | "full" | "full1080";
}

/** A provider feature that exists in code but is not deployed (no paid call is ever made for it). */
export class NotDeployedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotDeployedError";
  }
}

/** Worth retrying: timeouts, 5xx, network blips. */
export class TransientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransientError";
  }
}

/**
 * Our own network is down (DNS / no route / connect timeout): the request never reached the provider, so
 * nothing was started or billed. Jobs PAUSE and resume when the network is back instead of failing
 * (Shayan, 2026-11-22: the Mac's network dropped twice in one afternoon; a finish shipped unfinished).
 */
export class NetworkDownError extends TransientError {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "NetworkDownError";
  }
}

/** How long a job waits for the network before it is treated as an ordinary failure. */
export const NETWORK_PAUSE_MAX_MS = 2 * 3600_000;
export const NETWORK_RETRY_EVERY_MS = 60_000;

/** Pause decision for a job that hit NetworkDownError: wait (ms) or give up (null) after NETWORK_PAUSE_MAX_MS. */
export function networkPause(pausedSince: number | undefined, now = Date.now()): { delayMs: number; pausedSince: number } | null {
  const since = pausedSince ?? now;
  return now - since >= NETWORK_PAUSE_MAX_MS ? null : { delayMs: NETWORK_RETRY_EVERY_MS, pausedSince: since };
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
