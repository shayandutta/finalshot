import { describe, expect, it } from "vitest";
import { editDistance, labelMatch, productExpectation, productProblems, type ProductReading } from "./productCheck";

describe("labelMatch", () => {
  it("exact, ignoring case and punctuation", () => {
    expect(labelMatch("NORTHFIELD Cold Brew Oat Latte", "northfield — cold brew oat latte").status).toBe("exact");
  });
  it("M1b: fingers over the first letter -> partly hidden, not misspelled", () => {
    const m = labelMatch("NORTHFIELD COLD BREW OAT LATTE", "ORTHFIELD COLD BREW OAT LATTE");
    expect(m.status).toBe("partly_hidden");
    expect(m.missing).toEqual(["NORTHFIELD"]);
  });
  it("swapped letters -> misspelled", () => {
    const m = labelMatch("NORTHFIELD", "NORTHFEILD");
    expect(m.status).toBe("misspelled");
    expect(m.wrong).toEqual([{ expected: "NORTHFIELD", read: "NORTHFEILD" }]);
  });
  it("nothing read -> unreadable; words cut by the frame edge -> partly hidden", () => {
    expect(labelMatch("NORTHFIELD", "").status).toBe("unreadable");
    expect(labelMatch("COLD BREW OAT LATTE", "COLD BREW OAT").status).toBe("partly_hidden");
  });
  it("edit distance counts a transposition as one", () => {
    expect(editDistance("FIELD", "FEILD")).toBe(1);
    expect(editDistance("abc", "abc")).toBe(0);
  });
});

const ok: ProductReading = { present: true, count: 1, labelText: "NORTHFIELD COLD BREW OAT LATTE", labelFacing: "toward", coveredBy: "nothing", shapeMatches: true, colourMatches: true, deformed: false };
const can = { name: "NORTHFIELD can", labelText: "NORTHFIELD COLD BREW OAT LATTE" };

describe("productProblems", () => {
  it("a faithful product raises nothing", () => expect(productProblems(can, ok)).toEqual([]));
  it("missing, duplicated, deformed, off colour", () => {
    expect(productProblems(can, { ...ok, present: false })[0]).toMatch(/missing from the frame/);
    const p = productProblems(can, { ...ok, count: 2, deformed: true, colourMatches: false }).join(" | ");
    expect(p).toMatch(/appears 2 times/);
    expect(p).toMatch(/deformed/);
    expect(p).toMatch(/colours don't match/);
  });
  it("label covered by fingers names the cause and the fix", () => {
    const [p] = productProblems(can, { ...ok, labelText: "ORTHFIELD COLD BREW OAT LATTE", coveredBy: "fingers" });
    expect(p).toBe('the NORTHFIELD can\'s label is partly hidden, NORTHFIELD not fully visible (covered by fingers): keep the whole label "NORTHFIELD COLD BREW OAT LATTE" visible and unobstructed, fingers below it');
  });
  it("label turned away; no label check when the brand gave no text or the shot doesn't need it", () => {
    expect(productProblems(can, { ...ok, labelFacing: "away" })[0]).toMatch(/turn the label toward the camera/);
    expect(productProblems({ name: "lantern" }, { ...ok, labelText: "" })).toEqual([]);
    expect(productProblems({ ...can, labelRequired: false }, { ...ok, labelFacing: "away" })).toEqual([]);
  });
});

describe("productExpectation", () => {
  it("short name from the description, label text when given", () => {
    expect(productExpectation({ description: "A slim sage-green NORTHFIELD can, cream band", labelText: " NORTHFIELD " })).toEqual({ name: "slim sage-green NORTHFIELD can", labelText: "NORTHFIELD" });
    expect(productExpectation({ description: "An old brass lantern" })).toEqual({ name: "old brass lantern" });
  });
});
