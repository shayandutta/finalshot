import { describe, expect, it } from "vitest";
import { DEFAULT_FAL_IMAGE_MODEL, FAL_IMAGE_MODELS, FAL_KEYFRAME_REDRAWS, falImageConfig, falImagesUsd, falImageUsd, falKeyframeVideoRoute, falStillUsd } from "./falImage";
import { IMAGE_MODELS } from "./models";

const ON = { PROVIDER_MODE: "free", FAL_KEY: "k" };
const plan = {
  characters: [{}, {}], locations: [{}], subjects: [{}],
  shots: [
    { characterIds: ["c1", "c2"], subjectIds: ["p1"], locationId: "l1" },
    { characterIds: [], subjectIds: [], locationId: null },
    { characterIds: ["c1"], locationId: "l1" },
  ],
};

describe("cheap setup: fal stills (shared rules, fakes only)", () => {
  it("routes only H3 and the mix to fal stills", () => {
    expect(falKeyframeVideoRoute("fal:h3")).toBe(true);
    expect(falKeyframeVideoRoute("fal:h3-max")).toBe(true);
    expect(falKeyframeVideoRoute("fal:mix")).toBe(true);
    for (const id of ["modal:wan22", "fal:bytedance/seedance-2.0/image-to-video", "fal:fal-ai/kling-video/v3/pro/image-to-video", "", null, undefined]) expect(falKeyframeVideoRoute(id)).toBe(false);
  });

  it("availability: no FAL_KEY / mock / FAL_KEYFRAMES=0 / unknown model = off with the reason (never a swap)", () => {
    expect(falImageConfig({ PROVIDER_MODE: "free" })).toEqual({ on: false, reason: "needs FAL_KEY" });
    expect(falImageConfig({ ...ON, PROVIDER_MODE: "mock" })).toMatchObject({ on: false });
    expect(falImageConfig({ ...ON, FAL_KEYFRAMES: "0" })).toEqual({ on: false, reason: "FAL_KEYFRAMES=0" });
    expect(falImageConfig({ ...ON, FAL_IMAGE_MODEL: "nope" })).toMatchObject({ on: false, reason: expect.stringMatching(/unknown FAL_IMAGE_MODEL/) });
    const d = falImageConfig(ON);
    expect(d.on && d.model.key).toBe(DEFAULT_FAL_IMAGE_MODEL);
    const k = falImageConfig({ ...ON, FAL_IMAGE_MODEL: "kling-o1" });
    expect(k.on && k.model.edit).toBe("fal-ai/kling-image/o1");
  });

  it("prices: table values with a source + date; Kling O1 without refs is priced as the default's text-to-image", () => {
    for (const m of Object.values(FAL_IMAGE_MODELS)) expect(m.source).toMatch(/llms\.txt.*2026-11-29/);
    expect(falImageUsd(FAL_IMAGE_MODELS["seedream5-lite"]!, 3)).toBe(0.035);
    expect(falImageUsd(FAL_IMAGE_MODELS["seedream5-lite"]!, 0)).toBe(0.035);
    expect(falImageUsd(FAL_IMAGE_MODELS["kling-o1"]!, 2)).toBe(0.028);
    expect(falImageUsd(FAL_IMAGE_MODELS["kling-o1"]!, 0)).toBe(0.035);
    expect(falImageUsd(FAL_IMAGE_MODELS["nano-banana-2"]!, 1)).toBe(0.12);
  });

  it("plan estimate: (refs + keyframes) x price x redraws, only on the fal route", () => {
    // 4 reference images + 3 keyframes, all $0.035 on Seedream
    expect(falImagesUsd(plan, "fal:h3", ON)).toBeCloseTo(7 * 0.035 * FAL_KEYFRAME_REDRAWS, 4);
    // Kling O1: 4 no-ref refs at the default's $0.035, the keyframe without refs too, 2 keyframes with refs at $0.028
    expect(falImagesUsd(plan, "fal:mix", { ...ON, FAL_IMAGE_MODEL: "kling-o1" })).toBeCloseTo((5 * 0.035 + 2 * 0.028) * FAL_KEYFRAME_REDRAWS, 4);
    expect(falImagesUsd(plan, "modal:wan22", ON)).toBeUndefined();
    expect(falImagesUsd(plan, "fal:h3", { PROVIDER_MODE: "free" })).toBeUndefined();
  });

  it("per-job estimate: keyframe-stage nodes only, refs capped at the model's max", () => {
    expect(falStillUsd("shot_keyframe", "fal:h3", 3, ON)).toBe(0.035);
    expect(falStillUsd("character_sheet", "fal:mix", 0, { ...ON, FAL_IMAGE_MODEL: "nano-banana-2" })).toBe(0.12);
    expect(falStillUsd("shot_video", "fal:h3", 1, ON)).toBeUndefined();
    expect(falStillUsd("shot_keyframe", "modal:wan22", 1, ON)).toBeUndefined();
    expect(falStillUsd("shot_keyframe", "fal:h3", 1, { PROVIDER_MODE: "free" })).toBeUndefined();
  });

  it("the fal image models are listed as selectable, never defaultable", () => {
    const fal = IMAGE_MODELS.filter((m) => m.provider === "fal");
    expect(fal.map((m) => m.id)).toEqual(Object.keys(FAL_IMAGE_MODELS).map((k) => `falimg:${k}`));
    expect(fal.every((m) => !m.defaultable)).toBe(true);
  });
});
