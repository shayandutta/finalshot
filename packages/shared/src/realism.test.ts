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
    expect(p).toMatch(/85mm portrait lens from about two metres away, natural facial proportions, shallow depth of field/);
    expect(p).not.toMatch(/window|cooler fill|clutter|out-of-focus foreground/); // R2: no fixed light/framing phrases
    const lit = realisticPrompt({ subject: "wide shot. A woman stands on a cliff edge", setting: "Setting, outdoors in the open air: a misty canyon", light: "Soft overcast morning light, mist in the valley", camera: "wide" });
    expect(lit).toContain("Soft overcast morning light, mist in the valley.");
    expect(p).toMatch(/natural skin texture with pores/);
    expect(p).not.toMatch(/\bnot (a )?cartoon\b/i);
    expect(triggersIn(p)).toEqual([]);
  });

  it("video prompts: one simple motion + a camera move, live action", () => {
    expect(motionPrompt("Leo takes another bite.", "dolly_in")).toBe("Camera: a slow dolly in towards the subject. Leo takes another bite. Natural, unhurried movement, realistic physics. Live-action footage.");
    // the user's own camera words travel verbatim (Mountain Wanderer lost "helical" to "gentle handheld drift")
    const m = motionPrompt("She shifts her weight and looks around.", "helical", "a helical motion around the subject");
    expect(m).toContain("Camera: a helical motion around the subject.");
    expect(m).not.toMatch(/handheld|drift/);
  });
});
