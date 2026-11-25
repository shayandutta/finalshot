import { describe, expect, it } from "vitest";
import { ShotListSchema } from "../shotList";
import { resolveSpec } from "../shotSpec";
import { compileGeminiKeyframePrompt, compileVideoPrompt } from "../compilePrompt";
import { styleKeyframeLines, styleVideoLines } from "./prompts";

const plan = (extra: Record<string, unknown> = {}) => ShotListSchema.parse({
  title: "Style", characters: [], subjects: [],
  locations: [{ id: "l1", name: "Shop", description: "A small shop." }],
  shots: [{ id: "s1", order: 1, characterIds: [], locationId: "l1", camera: "wide", firstFrame: "The shop counter.", action: "A bell rings.", durationSec: 5 }],
  ...extra,
});

describe("gap #7: the style bible reaches the prompts", () => {
  it("with a style bible, the keyframe and video prompts carry its lines", () => {
    const p = plan({ styleBible: "symmetric-pastel" });
    const spec = resolveSpec(p, p.shots[0]!);
    expect(spec.styleBible).toBe("symmetric-pastel");
    for (const l of styleKeyframeLines("symmetric-pastel")) expect(compileGeminiKeyframePrompt(spec)).toContain(l.replace(/\.$/, ""));
    for (const l of styleVideoLines("symmetric-pastel")) expect(compileVideoPrompt(spec)).toContain(l.replace(/\.$/, ""));
  });
  it("without one, the prompts are exactly as before (no style lines, no field)", () => {
    const p = plan();
    const spec = resolveSpec(p, p.shots[0]!);
    expect(spec.styleBible).toBeUndefined();
    const withStyle = resolveSpec(plan({ styleBible: "gritty-handheld" }), plan().shots[0]!);
    expect(compileGeminiKeyframePrompt(spec)).not.toBe(compileGeminiKeyframePrompt(withStyle));
    for (const l of styleKeyframeLines("gritty-handheld")) expect(compileGeminiKeyframePrompt(spec)).not.toContain(l.replace(/\.$/, ""));
  });
});
