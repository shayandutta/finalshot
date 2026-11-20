import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { appearanceText, characterDescription, checkShotList, checkTargetLength, deliveredSeconds, ShotListSchema, type ShotList } from "./shotList";

const base = (): ShotList =>
  ShotListSchema.parse(JSON.parse(readFileSync(join(__dirname, "../../../fixtures/llm/shotlist/default.json"), "utf8")));

const withAction = (action: string, shotIndex = 0, characterIds?: string[]): ShotList => {
  const list = base();
  list.shots[shotIndex] = { ...list.shots[shotIndex]!, action, ...(characterIds ? { characterIds } : {}) };
  return list;
};

describe("locked character appearance", () => {
  it("the fixture plan is valid and every character has an appearance", () => {
    expect(checkShotList(base())).toEqual([]);
    for (const c of base().characters) expect(appearanceText(c.appearance)).toContain("Footwear:");
  });

  it("requires the appearance (schema), so the repair loop asks for it", () => {
    const raw = JSON.parse(JSON.stringify(base())) as { characters: { appearance?: unknown }[] };
    delete raw.characters[0]!.appearance;
    expect(ShotListSchema.safeParse(raw).success).toBe(false);
  });

  it("flags bare feet when the character wears boots", () => {
    const errors = checkShotList(withAction("Mara walks bare feet across the wet rocks."));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/bare feet.*Mara.*dark brown leather boots/);
  });

  it("flags shoes when the character is barefoot", () => {
    const list = withAction("Mara laces her sneakers by the door.");
    list.characters[0]!.appearance.footwear = "barefoot";
    expect(checkShotList(list)[0]).toMatch(/sneakers.*barefoot/);
  });

  it("flags outfit changes and wrong hair colour", () => {
    expect(checkShotList(withAction("Mara takes off her coat and hangs it up."))[0]).toMatch(/outfits are locked/);
    expect(checkShotList(withAction("Mara shakes out her blonde hair."))[0]).toMatch(/blonde hair.*short black hair/);
  });

  it("checks only the character the action names in a two-character shot", () => {
    // shot 3 has both; Tomas has white hair, so "white hair" about Tomas is fine
    expect(checkShotList(withAction("Tomas brushes rain from his white hair.", 2, ["c1", "c2"]))).toEqual([]);
    expect(checkShotList(withAction("Mara brushes rain from her white hair.", 2, ["c1", "c2"]))[0]).toMatch(/Mara/);
  });

  it("puts the appearance into the character sheet description", () => {
    const c = base().characters[0]!;
    expect(characterDescription(c)).toContain(`Outfit: ${c.appearance.outfit}`);
  });
});

describe("target length and delivered length", () => {
  it("holds the plan to the chosen length +/- 10%", () => {
    expect(checkTargetLength(base(), 20)).toEqual([]); // 5+4+5+6
    expect(checkTargetLength(base(), 10)[0]).toMatch(/add up to 20s.*between 9 and 11s/);
    expect(checkTargetLength(base(), 22)).toEqual([]); // 20 is within 19.8..24.2
    expect(checkTargetLength(base(), 24)[0]).toMatch(/between 21 and 27s/);
  });
  it("reports what the provider really delivers", () => {
    expect(deliveredSeconds(base(), { mode: "free", maxClipSec: 3, smokeClipSec: null, minClipSec: 0 })).toBe(12);
    expect(deliveredSeconds(base(), { mode: "free", maxClipSec: 3, smokeClipSec: 17 / 24, minClipSec: 0 })).toBe(2.8);
    expect(deliveredSeconds(base(), { mode: "paid", maxClipSec: null, smokeClipSec: null, minClipSec: 4 })).toBe(20);
  });

  it("free tier: 20s chosen, 4 shots capped at 3s -> the plan card can say ~12s before approve", () => {
    const four = { shots: [5, 5, 5, 5].map((d, i) => ({ ...base().shots[0]!, id: `s${i}`, order: i + 1, durationSec: d })) };
    const free = { mode: "free" as const, maxClipSec: 3, smokeClipSec: null, minClipSec: 0 };
    expect(deliveredSeconds(four, free)).toBe(12); // PlanCard: "Planned 20s, but the film will be about 12s"
    expect(20 - deliveredSeconds(four, free)).toBeGreaterThanOrEqual(1); // shortBy -> the warning shows
  });

  it("ambient shots (living stills) are not capped by the free tier's clip length", () => {
    const shots = [5, 5, 5, 5].map((d, i) => ({ ...base().shots[0]!, id: `s${i}`, order: i + 1, durationSec: d, motion: i < 2 ? ("ambient" as const) : ("live" as const) }));
    expect(deliveredSeconds({ shots }, { mode: "free", maxClipSec: 3, smokeClipSec: null, minClipSec: 0 })).toBe(16); // 5 + 5 + 3 + 3
  });
});


describe("A2 planner rules (ROADMAP R2, R6, R7)", () => {
  const base = () => ({
    title: "t", realPeople: [],
    characters: [{ id: "c1", name: "Mara", description: "a hiker", appearance: { face: "oval", hair: "dark brown ponytail", build: "slim", outfit: "grey hooded jacket", footwear: "brown boots" } }],
    locations: [{ id: "l1", name: "Cliff", description: "a rock ledge over a misty canyon", interior: false, light: "soft overcast morning light" }],
    shots: [
      { id: "s1", order: 1, characterIds: ["c1"], locationId: "l1", action: "She stands at the edge and looks around.", camera: "wide" as const, cameraMove: "helical" as const, cameraMoveText: "a helical motion around the subject", durationSec: 5, motion: "live" as const },
      { id: "s2", order: 2, characterIds: ["c1"], locationId: "l1", action: "She turns her head left.", camera: "medium" as const, cameraMove: "static" as const, durationSec: 5, motion: "live" as const },
    ],
  });
  it("a person is never an ambient still (R6)", () => {
    const l = base();
    l.shots[0]!.motion = "ambient" as never;
    expect(checkShotList(ShotListSchema.parse(l)).join(" ")).toMatch(/s1 is "ambient" but shows c1/);
    const empty = base();
    Object.assign(empty.shots[0]!, { motion: "ambient", characterIds: [] });
    expect(checkShotList(ShotListSchema.parse(empty))).toEqual([]);
  });
  it("an outdoor place has no indoor words (R2)", () => {
    const l = base();
    l.locations[0]!.light = "warm light from a window";
    expect(checkShotList(ShotListSchema.parse(l)).join(" ")).toMatch(/l1 is outdoors .* "window"/);
  });
  it("live shots at the model's native length (R7)", () => {
    const l = ShotListSchema.parse(base());
    expect(checkTargetLength(l, 10, 5)).toEqual([]);
    l.shots[1]!.durationSec = 3;
    expect(checkTargetLength(l, 10, 5).join(" ")).toMatch(/s2 must each be exactly 5s/);
  });
});
