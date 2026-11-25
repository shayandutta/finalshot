/**
 * WORKFLOWS_PLAN Phase 1 DoD: presets must not change any existing style's output. These snapshots were recorded on the
 * v31 code BEFORE the preset registry existed (commit e0c3852); every later phase must keep them byte-for-byte.
 * A deliberate prompt change updates the snapshot in the same commit, with the reason in the message.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyScript, parseScript } from "../scriptMode";
import { ShotListSchema, type ShotList } from "../shotList";
import { resolveSpec } from "../shotSpec";
import { compileGeminiKeyframePrompt, compileKeyframePrompt, compileNegative, compileVeoPrompt, compileVideoPrompt } from "../compilePrompt";

const root = join(__dirname, "../../../..");
const lantern = (): ShotList => {
  const plan = ShotListSchema.parse(JSON.parse(readFileSync(join(root, "evals/judge/regressions/lantern/plan-good.json"), "utf8")));
  return applyScript(plan, parseScript(readFileSync(join(root, "evals/judge/regressions/lantern/script.txt"), "utf8")));
};

const VARIANTS: { name: string; style?: ShotList["style"]; adLook?: ShotList["adLook"] }[] = [
  { name: "none" },
  { name: "default", style: "default" },
  { name: "calm_wide", style: "calm_wide" },
  { name: "social", style: "social" },
  { name: "ad (no look)", style: "ad" },
  { name: "ad ugc-phone", style: "ad", adLook: "ugc-phone" },
  { name: "ad brand-overcast", style: "ad", adLook: "brand-overcast" },
  { name: "ad brand-teal-orange", style: "ad", adLook: "brand-teal-orange" },
  { name: "ad brand-practical-dusk", style: "ad", adLook: "brand-practical-dusk" },
];

describe("prompt parity across styles (recorded on v31)", () => {
  for (const v of VARIANTS) {
    it(`${v.name}: every compiled prompt of the Lantern film`, () => {
      const base = lantern();
      const plan: ShotList = { ...base, specVersion: 2, ...(v.style ? { style: v.style } : {}), ...(v.adLook ? { adLook: v.adLook } : {}) };
      const out = [...plan.shots].sort((a, b) => a.order - b.order).map((s) => {
        const spec = resolveSpec(plan, s);
        return {
          shot: s.id,
          spec,
          keyframe: compileKeyframePrompt(spec),
          gemini: compileGeminiKeyframePrompt(spec),
          video: compileVideoPrompt(spec),
          veo: compileVeoPrompt(spec),
          negative: compileNegative(spec),
        };
      });
      expect(out).toMatchSnapshot();
    });
  }
});
