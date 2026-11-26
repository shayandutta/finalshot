/** Gap #17: the clip-level check of a planned mid-shot impossible event: which events, what a reply means. $0. */
import { describe, expect, it } from "vitest";
import { checkSurrealReply, surrealEventsToCheck, surrealItems, surrealVerdict } from "./surrealClip";

const wings = { element: "white wings", behaviour: "sprout from her back" };
const whale = { element: "a humpback whale", behaviour: "floats slowly in the sky above her", scale: "huge" };

describe("surrealEventsToCheck", () => {
  it("only elements that HAPPEN in the shot; never on a living still", () => {
    expect(surrealEventsToCheck({ spec: { surreal: [whale, wings] } })).toEqual([wings]);
    expect(surrealEventsToCheck({ motion: "ambient", spec: { surreal: [wings] } })).toEqual([]);
    expect(surrealEventsToCheck({})).toEqual([]);
    expect(surrealItems([wings])).toEqual([{ id: "E1", label: "white wings: sprout from her back" }]);
  });
});

describe("surrealVerdict (2 frames before the planned moment, 2 after)", () => {
  it("happened: not there before, there after", () => {
    expect(surrealVerdict(["no", "no", "yes", "yes"], 2)).toBe("happened");
    expect(surrealVerdict(["no", "unclear", "unclear", "yes"], 2)).toBe("happened");
    expect(surrealVerdict(["no", "yes", "yes", "yes"], 2)).toBe("happened"); // early, but it happens in the clip
  });
  it("missing: every frame after the moment reads no (a soft take problem)", () => {
    expect(surrealVerdict(["no", "no", "no", "no"], 2)).toBe("missing");
  });
  it("already there from the first frame: recorded, never soft", () => {
    expect(surrealVerdict(["yes", "yes", "yes", "yes"], 2)).toBe("already_there");
  });
  it("anything else is unclear", () => {
    expect(surrealVerdict(["no", "no", "unclear", "no"], 2)).toBe("unclear");
    expect(surrealVerdict(["yes", "no", "yes", "yes"], 2)).toBe("unclear");
  });
  it("the repair check wants one answer per frame per item", () => {
    const r = { frames: [{ note: "a" }, { note: "b" }, { note: "c" }, { note: "d" }], items: [{ id: "E1", happened: ["no", "yes"] as ("yes" | "no")[], reason: "" }] };
    expect(checkSurrealReply(r, [{ id: "E1" }, { id: "E2" }], 4)).toEqual(['item "E1": "happened" needs exactly 4 entries, one per image', '"items" is missing "E2": answer every item']);
  });
});
