import { describe, expect, it } from "vitest";
import { IMAGE_MODELS, isShippableVideoModel, VIDEO_CHOICES, VIDEO_MODELS } from "./models";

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
