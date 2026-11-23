import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkConcepts, checkConceptScores, conceptBrief, ConceptJudgeSchema, ConceptSetSchema, conceptTotal, pickConcept, ShotListSchema } from "./index";

const fixture = (p: string) => JSON.parse(readFileSync(join(__dirname, "../../../fixtures/llm", p), "utf8"));

describe("Part 1 concepts", () => {
  it("the fixture concepts and scores match the schemas", () => {
    const set = ConceptSetSchema.parse(fixture("concepts/default.json"));
    expect(set.concepts).toHaveLength(3);
    expect(checkConcepts(set.concepts)).toEqual([]);
    const judged = ConceptJudgeSchema.parse(fixture("concept_judge/default.json"));
    expect(checkConceptScores(judged.scores)).toEqual([]);
  });

  it("needs exactly 3 concepts and a known device", () => {
    const set = fixture("concepts/default.json");
    expect(ConceptSetSchema.safeParse({ concepts: set.concepts.slice(0, 2) }).success).toBe(false);
    expect(ConceptSetSchema.safeParse({ concepts: [{ ...set.concepts[0], device: "montage" }, ...set.concepts.slice(1)] }).success).toBe(false);
  });

  it("flags two concepts that are the same idea", () => {
    const { concepts } = ConceptSetSchema.parse(fixture("concepts/default.json"));
    expect(checkConcepts([concepts[0]!, { ...concepts[1]!, worldRule: concepts[0]!.worldRule.toUpperCase() }, concepts[2]!])[0]).toMatch(/concepts 1 and 2/);
  });

  it("the judge must score every concept once", () => {
    expect(checkConceptScores([{ index: 0 }, { index: 0 }, { index: 2 }])[0]).toMatch(/missing: 1/);
    expect(checkConceptScores([{ index: 0 }, { index: 1 }])).toHaveLength(1);
  });

  it("pre-selects the best total; a tie goes to the more feasible, then the earlier one", () => {
    const s = (index: number, surprise: number, feasibility: number) => ({ index, surprise, clarity: 5, emotionalTurn: 5, feasibility, note: "n" });
    expect(pickConcept([s(0, 5, 5), s(1, 9, 5), s(2, 6, 5)])).toBe(1);
    expect(pickConcept([s(0, 8, 4), s(1, 6, 6), s(2, 2, 2)])).toBe(1); // 22 = 22: feasibility wins
    expect(pickConcept([s(2, 5, 5), s(1, 5, 5), s(0, 5, 5)])).toBe(0);
    expect(conceptTotal(s(0, 1, 1))).toBe(12);
    expect(pickConcept([])).toBe(0);
  });

  it("the brief names every constraint; Script mode never rewrites the script", () => {
    const c = ConceptSetSchema.parse(fixture("concepts/default.json")).concepts[0]!;
    const idea = conceptBrief(c);
    for (const t of [c.worldRule, c.motif, c.anchorObject, c.transitionLanguage, c.sound, c.payoff, "acceleration"]) expect(idea).toContain(t);
    expect(idea).toMatch(/constraint/);
    expect(conceptBrief(c, "script")).toMatch(/Never change the script's words, scenes, places or order/);
  });

  it("a plan can carry the chosen concept", () => {
    const c = ConceptSetSchema.parse(fixture("concepts/default.json")).concepts[0]!;
    const plan = fixture("shotlist/default.json");
    expect(ShotListSchema.parse({ ...plan, concept: c }).concept?.device).toBe("acceleration");
  });
});

describe("E (batch 2): the concept's surreal elements", () => {
  const whale = { element: "a humpback whale", behaviour: "floats over the rooftops", scale: "huge" };
  it("reach the planner brief and must be declared by a shot (checkSurreal)", async () => {
    const { checkSurreal, conceptBrief } = await import("./concept");
    const c = { title: "T", logline: "A long enough logline.", worldRule: "whales swim in the air", device: "loop" as const, motif: "circles", anchorObject: "a kite", transitionLanguage: "match cuts on the kite", sound: "a hum", payoff: "the kite flies off", surreal: [whale] };
    expect(conceptBrief(c)).toContain('Surreal elements (declare each in "spec.surreal" of every shot that shows it, with its behaviour and scale): a humpback whale, floats over the rooftops, huge');
    expect(checkSurreal({ shots: [{ id: "s1" }] }, c)[0]).toMatch(/no shot declares them/);
    expect(checkSurreal({ shots: [{ id: "s1", spec: { surreal: [whale] } }] }, c)).toEqual([]);
    expect(checkSurreal({ shots: [{ id: "s1" }] }, { ...c, surreal: undefined })).toEqual([]);
  });
});
