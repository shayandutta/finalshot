/**
 * WORKFLOWS_PLAN Phase 1 DoD: the planner prompt for every existing style, recorded on v31 BEFORE the preset registry
 * (commit e0c3852). Presets must reproduce these byte-for-byte; a deliberate change updates the snapshot with a reason.
 */
import { describe, expect, it } from "vitest";
import { agentPlanPrompt, SHOTLIST_SYSTEM } from "./shotlist";

const base = { text: "A woman in a red cloak walks through a misty forest at dusk and finds a lantern.", durationSec: 30, aspect: "16:9", references: ["The user's photo of the PLACE: a pine forest"], clipSec: 5, shots: { min: 6, max: 8 } };

const STYLES = [
  { name: "none" },
  { name: "default", style: "default" as const },
  { name: "calm_wide", style: "calm_wide" as const },
  { name: "social", style: "social" as const },
  { name: "ad (no look)", style: "ad" as const },
  { name: "ad ugc-phone", style: "ad" as const, adLook: "ugc-phone" as const },
  { name: "ad brand-overcast", style: "ad" as const, adLook: "brand-overcast" as const },
  { name: "ad brand-teal-orange", style: "ad" as const, adLook: "brand-teal-orange" as const },
  { name: "ad brand-practical-dusk", style: "ad" as const, adLook: "brand-practical-dusk" as const },
];

describe("planner prompt parity across styles (recorded on v31)", () => {
  it("the system prompt", () => expect(SHOTLIST_SYSTEM).toMatchSnapshot());
  for (const s of STYLES) {
    const { name, ...style } = s;
    it(`${name}: idea`, () => expect(agentPlanPrompt({ ...base, ...style })).toMatchSnapshot());
    it(`${name}: revision`, () => expect(agentPlanPrompt({ ...base, ...style, previousPlan: { title: "x", shots: [] } })).toMatchSnapshot());
    it(`${name}: script + concept + avoid places`, () => expect(agentPlanPrompt({ ...base, ...style, script: ["She walks.", "She finds the lantern."], storyLogline: "A lantern.", concept: "World rule: light follows her.", avoidPlaces: ["a Lisbon tram street"] })).toMatchSnapshot());
  }
});
