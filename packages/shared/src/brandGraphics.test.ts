import { describe, expect, it } from "vitest";
import { endsOnLogoSting, featuresFromText, graphicsFor, headlineLines } from "./brandGraphics";
import { planGraphicsOf } from "./motionGraphics";

const shots = [1, 2, 3, 4, 5].map((n) => ({ id: `s${n}`, order: n }));
const creative = { formula: "visual_metaphor" as const, premise: "Burnt-out hours become wings. She flies past the queue.", tagline: "Your time, back in the air", cta: "Try it free" };
const kit = { name: "Northfield", tagline: "Built to last" };
const text = "A 30s brand film for Northfield, a scheduling app. Features: one-tap booking, smart reminders and team calendars, plus offline mode.";

describe("ads gap #9: code sets plan.graphics for brand films", () => {
  it("features: the user's own words from a features / benefits list or bullets, at most 3, row-sized", () => {
    expect(featuresFromText(text)).toEqual(["One-tap booking", "Smart reminders", "Team calendars"]);
    expect(featuresFromText("Make an ad.\n- Charges in 10 minutes\n- Waterproof to 50 m\n")).toEqual(["Charges in 10 minutes", "Waterproof to 50 m"]);
    expect(featuresFromText("The benefits include \"less noise\" and better sleep.")).toEqual(["Less noise", "Better sleep"]);
    expect(featuresFromText("A moody short about a lighthouse keeper.")).toEqual([]);
    expect(featuresFromText("Features: an extremely long description of a feature that will never fit on a single card row")[0]!.length).toBeLessThanOrEqual(40);
  });
  it("headline: short taglines stay one line, long ones split near the middle", () => {
    expect(headlineLines("Built to last")).toEqual(["Built to last"]);
    expect(headlineLines("Your time, back in the air")).toEqual(["Your time,", "back in the air"]);
  });
  it("ad-brand + features + kit: headline after the hook, card after the middle shot, logo sting at the end", () => {
    const g = graphicsFor({ workflow: "ad-brand", shots, endCard: { text: "Book your first slot" } }, creative, kit, text);
    expect(g.map((x) => [x.afterShotId ?? "end", x.scene.kind, x.transition])).toEqual([["s1", "headline", "dissolve"], ["s3", "card", "push"], ["end", "logo_sting", "dissolve"]]);
    expect(g[0]!.scene).toMatchObject({ lines: ["Your time,", "back in the air"], accent: 1 });
    expect(g[1]!.scene).toMatchObject({ title: "Northfield", rows: [{ text: "One-tap booking" }, { text: "Smart reminders" }, { text: "Team calendars" }] });
    expect(g[2]!.scene).toMatchObject({ name: "Northfield", tagline: "Book your first slot" });
    expect(planGraphicsOf({ graphics: g }).invalid).toBeUndefined();
    expect(endsOnLogoSting({ graphics: g })).toBe(true);
  });
  it("no kit: no sting (the plan's own end card stays); the visual-metaphor creative alone also qualifies", () => {
    const g = graphicsFor({ workflow: "ad-ugc", shots }, creative, null, text);
    expect(g.map((x) => x.scene.kind)).toEqual(["headline", "card"]);
    expect(endsOnLogoSting({ graphics: g })).toBe(false);
  });
  it("other films are untouched: another workflow / formula, no features named, a 1-shot film -> []", () => {
    expect(graphicsFor({ workflow: "ad-ugc", shots }, { ...creative, formula: "comedic_reversal" }, kit, text)).toEqual([]);
    expect(graphicsFor({ workflow: "cinematic", shots }, null, kit, text)).toEqual([]);
    expect(graphicsFor({ workflow: "ad-brand", shots }, creative, kit, "A brand film for Northfield.")).toEqual([]);
    expect(graphicsFor({ workflow: "ad-brand", shots: shots.slice(0, 1) }, creative, kit, text)).toEqual([]);
  });
  it("2 shots: headline and card both follow the hook (plan order); no creative -> the kit tagline is the headline", () => {
    const g = graphicsFor({ workflow: "ad-brand", shots: shots.slice(0, 2) }, null, kit, text);
    expect(g.map((x) => [x.afterShotId ?? "end", x.scene.kind])).toEqual([["s1", "headline"], ["s1", "card"], ["end", "logo_sting"]]);
    expect(g[0]!.scene).toMatchObject({ lines: ["Built to last"] });
    expect(g[2]!.scene).toMatchObject({ tagline: "Built to last" });
  });
});
