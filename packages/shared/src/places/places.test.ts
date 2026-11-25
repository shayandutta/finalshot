import { describe, expect, it } from "vitest";
import { findPlacePack, pickPlaceType, pickWeather, placePackBrief, PLACE_PACKS, PlacePackSchema, TOKYO } from "./index";

describe("place packs (WORKFLOWS_PLAN §4d)", () => {
  it("every hand-written pack is valid and has unique place-type ids", () => {
    for (const p of PLACE_PACKS) {
      expect(PlacePackSchema.safeParse(p).success).toBe(true);
      expect(new Set(p.placeTypes.map((t) => t.id)).size).toBe(p.placeTypes.length);
      expect(p.source).toBe("hand");
    }
  });
  it("Tokyo: left-hand traffic, Japanese signs, no brands, a negative list the checks can read", () => {
    expect(TOKYO.traffic.side).toBe("left");
    expect(TOKYO.signage.script).toMatch(/Japanese/);
    expect(TOKYO.signage.rules.join(" ")).toMatch(/never a real brand/);
    expect(TOKYO.negatives.join(" ")).toMatch(/cars driving on the right/);
  });
  it("finds the pack by whole words only", () => {
    expect(findPlacePack("suddenly he's in the busy streets of Tokyo")?.id).toBe("tokyo");
    expect(findPlacePack("a night in Shibuya")?.id).toBe("tokyo");
    expect(findPlacePack("a Moroccan souk")).toBeUndefined();
    expect(findPlacePack("tokyoite cafe in Berlin")).toBeUndefined();
  });
  it("picks the place type with the most keyword hits, else the first (the scramble crossing)", () => {
    expect(pickPlaceType(TOKYO, "a narrow alley with lanterns and an izakaya").id).toBe("izakaya_alley");
    expect(pickPlaceType(TOKYO, "the station at rush hour with commuters").id).toBe("station_exit");
    expect(pickPlaceType(TOKYO, "Tokyo at night").id).toBe("scramble_crossing");
  });
  it("weather: rain words pick the rain variant", () => {
    expect(pickWeather(TOKYO, "a rainy night")?.id).toBe("rain");
    expect(pickWeather(TOKYO, "a dry night")).toBeUndefined();
  });
  it("the brief names the main place, the rules and what must never appear", () => {
    const b = placePackBrief(TOKYO, "Tokyo crossing at night");
    expect(b).toMatch(/Main place: a huge Tokyo scramble crossing/);
    expect(b).toMatch(/drives on the LEFT/);
    expect(b).toMatch(/Never: cars driving on the right/);
  });
});
