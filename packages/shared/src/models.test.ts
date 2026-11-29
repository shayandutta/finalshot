import { describe, expect, it } from "vitest";
import { IMAGE_MODELS, isShippableVideoModel, retiredVideoModel, VIDEO_CHOICES, VIDEO_MODELS, videoChoicesFor, videoChoiceUnavailable } from "./models";
import { SessionCreateBody } from "./agent";

/** Study-only models (OpenMontage, HoloCine) can never be defaulted or picked (ROADMAP / VIMAX_PORT). */
describe("model registry: not-shippable models", () => {
  it("never defaults or offers a not-shippable model", () => {
    for (const m of VIDEO_MODELS.filter((x) => x.shippable === false)) {
      expect(m.defaultable).toBe(false);
      expect(m.licence.commercial).not.toBe(true);
      expect(VIDEO_CHOICES.some((c) => c.id === m.id)).toBe(false);
    }
    expect(isShippableVideoModel("study:holocine")).toBe(false);
    expect(isShippableVideoModel("modal:wan22")).toBe(true);
  });
  it("only defaults models with a confirmed commercial licence", () => {
    for (const m of [...IMAGE_MODELS, ...VIDEO_MODELS].filter((x) => x.defaultable)) expect(m.licence.commercial).toBe(true);
  });
});

/** Gap 3: the composer shows only what can run here; the API refuses the rest with the reason. */
describe("video choice availability", () => {
  const modal = { MODAL_VIDEO_URL: "https://m", MODAL_PROXY_KEY: "k", MODAL_PROXY_SECRET: "s" };
  const fal = VIDEO_CHOICES.filter((c) => c.id.startsWith("fal:")).map((c) => c.id);
  it("fal models (Seedance, Kling, fal:mix) need FAL_KEY in every real mode", () => {
    expect(fal).toEqual(expect.arrayContaining(["fal:mix", "fal:h3", "fal:bytedance/seedance-2.0/image-to-video", "fal:fal-ai/kling-video/v3/pro/image-to-video"]));
    for (const mode of ["free", "paid"]) for (const id of fal) {
      expect(videoChoiceUnavailable(id, { PROVIDER_MODE: mode, ...modal })).toBe("needs FAL_KEY");
      expect(videoChoiceUnavailable(id, { PROVIDER_MODE: mode, FAL_KEY: "x" })).toBeNull();
    }
  });
  it("Modal needs its URL + proxy key + secret", () => {
    expect(videoChoiceUnavailable("modal:wan22", { PROVIDER_MODE: "free" })).toBe("needs MODAL_VIDEO_URL");
    expect(videoChoiceUnavailable("modal:wan22", { PROVIDER_MODE: "free", MODAL_VIDEO_URL: "https://m" })).toBe("needs MODAL_VIDEO_URL");
    expect(videoChoiceUnavailable("modal:ltx2", { PROVIDER_MODE: "paid", ...modal })).toBeNull();
  });
  it("Kaggle is retired (2026-11-26): never offered, never available in any mode; the reason names the removal", () => {
    expect(VIDEO_CHOICES.some((c) => c.id.startsWith("kaggle:"))).toBe(false);
    for (const mode of ["free", "paid", "mock"]) expect(videoChoiceUnavailable("kaggle:wan2.2-ti2v-5b", { PROVIDER_MODE: mode, ...modal })).toBe("Kaggle was removed (2026-11-26)");
    expect(retiredVideoModel("kaggle:wan2.2-ti2v-5b")).toBe("Kaggle was removed (2026-11-26)");
    expect(retiredVideoModel("modal:wan22")).toBeNull();
    expect(retiredVideoModel(null)).toBeNull();
  });
  it("mock mode: every choice is a mock clip, so all are available; an unknown id never is", () => {
    for (const c of videoChoicesFor({ PROVIDER_MODE: "mock" })) expect(c).toMatchObject({ available: true });
    expect(videoChoiceUnavailable("fal:some/other-model", { PROVIDER_MODE: "mock", FAL_KEY: "x" })).toBe("not a video model the composer offers");
  });
  it("videoChoicesFor: every composer choice, in order, with the reason on the unavailable ones", () => {
    const list = videoChoicesFor({ PROVIDER_MODE: "free", ...modal });
    expect(list.map((c) => c.id)).toEqual(VIDEO_CHOICES.map((c) => c.id));
    expect(list.find((c) => c.id === "modal:wan22")).toEqual({ ...VIDEO_CHOICES[0], available: true });
    expect(list.find((c) => c.id === "fal:mix")).toMatchObject({ available: false, reason: "needs FAL_KEY" });
    // H3 (2026-11-29): shown with its price, disabled without FAL_KEY (never swapped)
    expect(list.find((c) => c.id === "fal:h3")).toMatchObject({ available: false, reason: "needs FAL_KEY", note: expect.stringMatching(/\$0\.20 per 5s clip/) });
  });
  it("the session schema accepts every composer choice (fal ones too) and nothing else", () => {
    const base = { text: "a film", aspect: "16:9", durationSec: 20, attachmentIds: [] };
    for (const c of VIDEO_CHOICES) expect(SessionCreateBody.safeParse({ ...base, videoModel: c.id }).success).toBe(true);
    expect(SessionCreateBody.safeParse({ ...base, videoModel: "fal:bytedance/seedance-2.0/fast/image-to-video" }).success).toBe(false);
  });
});
