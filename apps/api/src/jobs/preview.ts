import type { Node } from "@frameloop/db";
import { MODAL_CONTAINER_USD_PER_SEC, MODAL_OVERHEAD_SEC, type ModalVideoModel } from "@frameloop/providers";
import { round4, type ActionPrice } from "@frameloop/shared";

/** A node a batch starts a job for (what a price preview needs to know about it). */
export interface StartedNode { type: string; modelId: string }

/** Thrown inside a preview transaction so it always rolls back. */
export const PREVIEW_ROLLBACK = Symbol("price preview rollback");

/** generateProject's selection: "stale" = stale only; "all" = idle/stale/failed; "images" = "all" minus videos and film. */
export function generateSelection(scope: "stale" | "all" | "images"): (node: Pick<Node, "status" | "type">) => boolean {
  const wanted = new Set(scope === "stale" ? ["stale"] : ["idle", "stale", "failed"]);
  return (node) => wanted.has(node.status) && (scope !== "images" || (node.type !== "shot_video" && node.type !== "final_film"));
}

/** The real (non-still) video clips in a batch: living stills ("still:ffmpeg") are made locally in seconds. */
export const liveVideos = (started: StartedNode[]) => started.filter((n) => n.type === "shot_video" && n.modelId !== "still:ffmpeg");

/**
 * The batch's fixed cost on top of its jobs: a batch with Modal clips pays one cold start + the idle minute after the
 * last clip (the same overhead the plan card's follow-up estimate adds). 0 for every other provider.
 */
export function batchOverheadUsd(started: StartedNode[]): number {
  const modal = liveVideos(started).find((n) => n.modelId.startsWith("modal:"));
  if (!modal) return 0;
  return round4((MODAL_OVERHEAD_SEC[modal.modelId.slice("modal:".length) as ModalVideoModel] ?? 0) * MODAL_CONTAINER_USD_PER_SEC);
}

/** One button's price: the batch's job estimates (createJob's estimateUsd, as the budget gate counts them) + overhead. */
export function actionPrice(batch: { estimatedUsd: number; started: StartedNode[]; jobIds: string[] }): ActionPrice {
  return { usd: round4(batch.estimatedUsd + batchOverheadUsd(batch.started)), jobs: batch.jobIds.length, videos: liveVideos(batch.started).length };
}

/**
 * Rough minutes left while clips are being made, ONLY from our own past runs (etaMinutes basis "history"); a default
 * planning constant is never shown as an ETA (null: the UI shows the stage and the count instead).
 */
export function etaFromHistory(eta: { minutes: number; basis: "history" | "default" } | null): number | null {
  return eta && eta.basis === "history" ? eta.minutes : null;
}
