import { describe, expect, it } from "vitest";
import { filterTriggers, motionPrompt, realisticPrompt, triggersIn } from "./realism";

// what the Paratha run actually sent (audit, 2026-11-20)
const PARATHA_SHEET = "Character reference sheet, front, side and back views, plain background. Leo: Age 30, slim build, gentle face, short messy brown hair, wearing wire-rimmed spectacles and a plain grey t-shirt..";
const PARATHA_ROOM = "Bedroom: A small cozy apartment bedroom with warm lamp lighting, a neat bed with white sheets, and wooden walls.";

describe("realism prompt adapter (§5.10)", () => {
  it("rewrites or drops every cartoon trigger the Paratha prompts carried", () => {
    expect(triggersIn(PARATHA_SHEET)).toEqual(expect.arrayContaining(["Character reference sheet"]));
    expect(triggersIn(PARATHA_ROOM)).toEqual(["cozy"]);
    const clean = filterTriggers(`${PARATHA_SHEET} ${PARATHA_ROOM} A cute, whimsical anime character in vibrant colours.`);
    expect(triggersIn(clean)).toEqual([]);
    expect(clean).toContain("lived-in apartment bedroom");
    expect(clean).not.toMatch(/\.\./); // no doubled full stops
  });

  it("states the medium FIRST, then subject, setting, light, lens and texture (no negative words)", () => {
    const p = realisticPrompt({ subject: "medium shot. Leo tears a piece of paratha with his right hand and chews", setting: `Setting: ${PARATHA_ROOM}`, camera: "close" });
    expect(p).toMatch(/^Candid 35mm film photograph\./);
    expect(p.indexOf("Leo tears")).toBeLessThan(p.indexOf("Setting:"));
    expect(p).toMatch(/85mm lens, shallow depth of field/);
    expect(p).toMatch(/contrasting cooler fill/); // two light colours, not one amber
    expect(p).toMatch(/natural skin texture with pores/);
    expect(p).not.toMatch(/\bnot (a )?cartoon\b/i);
    expect(triggersIn(p)).toEqual([]);
  });

  it("video prompts: one simple motion + a camera move, live action", () => {
    const m = motionPrompt("Leo takes another bite.", "close");
    expect(m).toBe("Leo takes another bite. Natural, unhurried movement, realistic physics. Camera: slow subtle push-in. Live-action footage, natural light.");
  });
});
