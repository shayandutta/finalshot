import { describe, expect, it } from "vitest";
import { UnprocessableEntityException } from "@nestjs/common";
import { pickVideoModel, refusePick, unavailableMessage } from "./videoModel";

/** Gap 3: a pick that cannot run here is refused with the reason; a film never silently swaps models. */
describe("video model pick", () => {
  const modal = { MODAL_VIDEO_URL: "https://m", MODAL_PROXY_KEY: "k", MODAL_PROXY_SECRET: "s" };
  const free = { PROVIDER_MODE: "free", ...modal };
  const seedance = "fal:bytedance/seedance-2.0/image-to-video";

  it("refuses a fal pick (Seedance, Kling, fal:mix) without FAL_KEY with a 422 naming the reason", () => {
    for (const id of [seedance, "fal:mix", "fal:fal-ai/kling-video/v3/pro/image-to-video"]) {
      let err: unknown;
      try { refusePick(id, free); } catch (e) { err = e; }
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      expect((err as UnprocessableEntityException).getStatus()).toBe(422);
      expect((err as Error).message).toBe(`video model "${id}" is not available here (needs FAL_KEY): add FAL_KEY to .env and restart, or pick another model`);
    }
  });
  it("passes an available pick and no pick; the film uses the pick itself", () => {
    expect(() => refusePick(seedance, { ...free, FAL_KEY: "x" })).not.toThrow();
    expect(() => refusePick(undefined, free)).not.toThrow();
    expect(pickVideoModel(seedance, { ...free, FAL_KEY: "x" })).toEqual({ provider: "fal", modelId: seedance });
    expect(pickVideoModel("modal:ltx2", free)).toEqual({ provider: "modal", modelId: "modal:ltx2" });
  });
  it("an unavailable pick is never returned as if it were the model: the default comes back WITH the reason", () => {
    expect(pickVideoModel("fal:mix", free)).toEqual({ provider: "modal", modelId: "modal:wan22", unavailable: { picked: "fal:mix", reason: "needs FAL_KEY" } });
    expect(pickVideoModel("modal:wan22", { PROVIDER_MODE: "free" })).toEqual({ provider: "still", modelId: "still:ffmpeg", unavailable: { picked: "modal:wan22", reason: "needs MODAL_VIDEO_URL" } });
    // Kaggle removed (2026-11-26): an older pick maps to the default, with the reason (shown, never silent)
    expect(pickVideoModel("kaggle:wan2.2-ti2v-5b", { PROVIDER_MODE: "paid", FAL_KEY: "x", SEEDANCE_DRAFT_MODEL: "d" })).toMatchObject({ modelId: "fal:d", unavailable: { picked: "kaggle:wan2.2-ti2v-5b", reason: "Kaggle was removed (2026-11-26)" } });
    expect(pickVideoModel("kaggle:wan2.2-ti2v-5b", { PROVIDER_MODE: "free", MODAL_VIDEO_URL: "u", MODAL_PROXY_KEY: "k", MODAL_PROXY_SECRET: "s" })).toMatchObject({ modelId: "modal:wan22", unavailable: { reason: "Kaggle was removed (2026-11-26)" } });
    expect(unavailableMessage({ picked: "kaggle:x", reason: "Kaggle was removed (2026-11-26)" })).toBe('video model "kaggle:x" is not available here (Kaggle was removed (2026-11-26)): pick another model');
  });
  it("no pick = the environment's default; mock mode = the mock clip whatever was picked", () => {
    expect(pickVideoModel(null, free)).toEqual({ provider: "modal", modelId: "modal:wan22" });
    expect(pickVideoModel(null, { PROVIDER_MODE: "paid", SEEDANCE_DRAFT_MODEL: "bytedance/seedance-2.0/fast/image-to-video" })).toEqual({ provider: "fal", modelId: "fal:bytedance/seedance-2.0/fast/image-to-video" });
    expect(pickVideoModel(seedance, { PROVIDER_MODE: "mock" })).toEqual({ provider: "mock", modelId: "mock:video" });
    expect(() => refusePick(seedance, { PROVIDER_MODE: "mock" })).not.toThrow();
  });
});
