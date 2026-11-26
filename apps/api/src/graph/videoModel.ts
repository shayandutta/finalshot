import { UnprocessableEntityException } from "@nestjs/common";
import { DEFAULT_VIDEO_MODEL, videoChoiceUnavailable, type VideoModelEnv } from "@frameloop/shared";

/**
 * Gap 3 (docs/GAPS_1126_PLAN.md): the shot-video model a film uses for the user's pick. Pure (the env is passed in;
 * defaults.ts passes the API's), so it is tested without a server or a database.
 * A film never silently swaps the pick for another model: a pick that cannot run here (a fal model without FAL_KEY,
 * Modal without its URL, Kaggle outside free mode) is refused at session create and wherever a shot video is made,
 * and the session shows the reason.
 */
export type VideoEnv = VideoModelEnv & { SEEDANCE_DRAFT_MODEL?: string };

export interface UnavailablePick { picked: string; reason: string }

export function unavailableMessage(u: UnavailablePick): string {
  const fix = u.reason.startsWith("needs ") ? `add ${u.reason.slice("needs ".length)} to .env and restart, or pick another model` : "pick another model";
  return `video model "${u.picked}" is not available here (${u.reason}): ${fix}`;
}

/**
 * The model for a pick: the pick itself when it can run here; otherwise the environment's default WITH `unavailable`
 * (the reason), which callers either refuse on or show. No pick = the default (paid: Seedance draft; free: Wan on
 * Modal, else Kaggle; mock: the mock clip).
 */
export function pickVideoModel(videoModelId: string | null | undefined, e: VideoEnv): { provider: string; modelId: string; unavailable?: UnavailablePick } {
  const fallback = e.PROVIDER_MODE === "mock" ? { provider: "mock", modelId: "mock:video" }
    : e.PROVIDER_MODE === "paid" ? { provider: "fal", modelId: `fal:${e.SEEDANCE_DRAFT_MODEL}` } // draft tier
    : e.MODAL_VIDEO_URL ? { provider: "modal", modelId: DEFAULT_VIDEO_MODEL } : { provider: "kaggle", modelId: "kaggle:wan2.2-ti2v-5b" };
  if (!videoModelId || e.PROVIDER_MODE === "mock") return fallback;
  const reason = videoChoiceUnavailable(videoModelId, e);
  if (reason) return { ...fallback, unavailable: { picked: videoModelId, reason } };
  return { provider: videoModelId.split(":")[0]!, modelId: videoModelId };
}

/** Throws a 422 with the reason when the pick cannot run here; no pick or an available one passes. */
export function refusePick(videoModelId: string | null | undefined, e: VideoEnv): void {
  const { unavailable } = pickVideoModel(videoModelId, e);
  if (unavailable) throw new UnprocessableEntityException(unavailableMessage(unavailable));
}
