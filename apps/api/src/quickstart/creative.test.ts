/** Ads gap #1: the creative director step on the fixture LLM (fixtures/llm/creative/default.json) and fakes. $0. */
import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { FixtureTransport, LlmClient, type LlmTransport } from "@frameloop/llm";
import { creativeNote, directCreative } from "./creative";

const fixtures = join(process.cwd(), "../../fixtures/llm");

describe("directCreative", () => {
  it("scores the fixture's candidates and keeps the best", async () => {
    const c = await directCreative(new LlmClient(new FixtureTransport(fixtures)), { text: "an ad for Northfield coffee", durationSec: 30 });
    expect(c?.formula).toBe("comedic_reversal");
    expect(c?.total).toBe(22);
    expect(c?.alternatives).toEqual([{ formula: "problem_agitation_solution", premise: expect.any(String), total: 19 }]);
    expect(creativeNote(c)).toBe('comedic reversal · 22/25 (vs problem agitation solution 19/25) · "Exchange your mornings."');
  });
  it("repairs an offer that breaks the rules (two of one formula)", async () => {
    const good = (await import("../../../../fixtures/llm/creative/default.json")).default;
    const bad = { candidates: good.candidates.map((x: object) => ({ ...x, formula: "testimonial" })) };
    const prompts: string[] = [];
    const fake: LlmTransport = { name: "fake", async complete(req) { prompts.push(req.prompt); return { text: JSON.stringify(prompts.length === 1 ? bad : good), inputTokens: 0, outputTokens: 0, model: "fake" }; } };
    const c = await directCreative(new LlmClient(fake), { text: "ad", durationSec: 30 });
    expect(prompts[1]).toMatch(/DIFFERENT formula/);
    expect(c?.formula).toBe("comedic_reversal");
  });
  it("never fails the plan: a broken writer returns undefined", async () => {
    const down: LlmTransport = { name: "down", async complete() { throw new Error("quota"); } };
    expect(await directCreative(new LlmClient(down), { text: "ad", durationSec: 30 })).toBeUndefined();
    expect(creativeNote(undefined)).toMatch(/planning from the brief/);
  });
});
