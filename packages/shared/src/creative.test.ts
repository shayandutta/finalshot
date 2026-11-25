import { describe, expect, it } from "vitest";
import { checkCreativeOffer, creativeBrief, creativeOn, CreativeOfferSchema, creativeTotal, pickCreative, type CreativeCandidate } from "./creative";
import { ShotListSchema } from "./shotList";

const cand = (over: Partial<CreativeCandidate> = {}): CreativeCandidate => ({
  formula: "comedic_reversal",
  premise: "A woman returns a boxed BAD MORNINGS to a deadpan clerk.",
  beats: [{ kind: "hook", text: "the box slams on the counter" }, { kind: "turn", text: "he swaps it for the tin" }, { kind: "payoff", text: "she sips in the sun" }],
  lines: [{ speaker: "Woman", text: "I'd like to return my mornings.", beat: 1 }],
  tagline: "Exchange your mornings.",
  cta: "Try it today",
  scores: { hook: 5, clarity: 4, brandFit: 4, memorability: 5, feasibility: 4 },
  ...over,
});

describe("creative director: pick + checks", () => {
  it("keeps the best total (ties: the first) and the others as alternatives", () => {
    const a = cand(), b = cand({ formula: "testimonial", scores: { hook: 5, clarity: 5, brandFit: 5, memorability: 5, feasibility: 5 } }), c = cand({ formula: "visual_metaphor" });
    const p = pickCreative({ candidates: [a, b, c] });
    expect(p.formula).toBe("testimonial");
    expect(p.total).toBe(25);
    expect(p.alternatives.map((x) => [x.formula, x.total])).toEqual([["comedic_reversal", 22], ["visual_metaphor", 22]]);
    expect(pickCreative({ candidates: [a, c] }).formula).toBe("comedic_reversal");
    expect(creativeTotal(a)).toBe(22);
  });
  it("a good offer passes", () => {
    expect(checkCreativeOffer({ candidates: [cand(), cand({ formula: "testimonial" })] }, { durationSec: 30 })).toEqual([]);
  });
  it("each failure gets an instruction", () => {
    const e = (c: CreativeCandidate[], sec = 30) => checkCreativeOffer({ candidates: c }, { durationSec: sec }).join("\n");
    expect(e([cand(), cand()])).toMatch(/DIFFERENT formula/);
    expect(e([cand({ beats: [{ kind: "setup", text: "x" }, { kind: "turn", text: "y" }, { kind: "payoff", text: "z" }] }), cand({ formula: "testimonial" })])).toMatch(/candidate 1: the first beat is the "hook"/);
    expect(e([cand(), cand({ formula: "testimonial", beats: [{ kind: "hook", text: "x" }, { kind: "turn", text: "y" }, { kind: "setup", text: "z" }] })])).toMatch(/candidate 2: the last beat is the "payoff" or the "cta"/);
    const long = Array.from({ length: 6 }, () => ({ speaker: "A", text: "one two three four five six seven eight nine ten" }));
    expect(e([cand({ lines: long }), cand({ formula: "testimonial" })], 15)).toMatch(/the dialogue is 60 words; at most 18/);
    expect(e([cand({ lines: [{ speaker: "A", text: Array(25).fill("word").join(" ") }] }), cand({ formula: "testimonial" })])).toMatch(/too long to say in one shot/);
    expect(e([cand({ lines: [{ speaker: "A", text: "hi", beat: 5 }] }), cand({ formula: "testimonial" })])).toMatch(/names beat 5, but there are 3 beats/);
    expect(e([cand({ tagline: "one two three four five six seven eight nine" }), cand({ formula: "testimonial", cta: "buy it now right here today please" })])).toMatch(/tagline has 9 words[\s\S]*call to action has 7 words/);
  });
  it("the schema refuses one candidate or a score out of range", () => {
    expect(CreativeOfferSchema.safeParse({ candidates: [cand()] }).success).toBe(false);
    expect(CreativeOfferSchema.safeParse({ candidates: [cand(), cand({ scores: { hook: 6, clarity: 4, brandFit: 4, memorability: 5, feasibility: 4 } })] }).success).toBe(false);
  });
});

describe("creative director: when it runs, what the planner gets", () => {
  it("on for the ad presets, off otherwise, forced by the session flag", () => {
    expect(creativeOn({ workflow: "ad-ugc" })).toBe(true);
    expect(creativeOn({ style: "ad", adLook: "brand-overcast" })).toBe(true);
    expect(creativeOn({ workflow: "cinematic" })).toBe(false);
    expect(creativeOn({})).toBe(false);
    expect(creativeOn({ workflow: "social", creative: true })).toBe(true);
    expect(creativeOn({ workflow: "ad-brand", creative: false })).toBe(false);
  });
  it("the brief lists formula, premise, beats, lines, tagline and CTA", () => {
    const b = creativeBrief(cand());
    expect(b).toMatch(/^Formula: comedic reversal/);
    expect(b).toContain("1. hook: the box slams on the counter");
    expect(b).toContain(`- Woman (beat 1): "I'd like to return my mornings."`);
    expect(b).toContain(`Tagline: "Exchange your mornings."`);
    expect(creativeBrief(cand({ lines: [] }))).toContain("No dialogue");
  });
  it("is stored on the plan", () => {
    const creative = pickCreative({ candidates: [cand(), cand({ formula: "testimonial" })] });
    const plan = ShotListSchema.parse({ title: "t", locations: [{ id: "l1", name: "Shop", description: "a pastel shop" }], shots: [{ id: "s1", order: 1, characterIds: [], locationId: "l1", firstFrame: "f", action: "a", camera: "wide" }], creative });
    expect(plan.creative?.tagline).toBe("Exchange your mornings.");
  });
});
