import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { checkShotList, ShotListSchema } from "@frameloop/shared";
import { BudgetExceededError, FixtureTransport, LlmClient, LlmOutputError, redact, type LlmCallRecord, type LlmTransport } from "./index";

/** Transport that replays a list of raw replies, one per call. */
function scripted(replies: string[]): LlmTransport & { calls: string[] } {
  const calls: string[] = [];
  return {
    name: "scripted",
    calls,
    async complete(req) {
      calls.push(req.prompt);
      return { text: replies[Math.min(calls.length - 1, replies.length - 1)]!, inputTokens: 100, outputTokens: 50, model: "test" };
    },
  };
}

const fixtures = join(process.cwd(), "../../fixtures/llm");
const req = (prompt: string) => ({ purpose: "shotlist", system: "s", prompt, check: checkShotList });

describe("structured()", () => {
  it("returns the default fixture shot list with zero repairs", async () => {
    const llm = new LlmClient(new FixtureTransport(fixtures));
    const { value, repairs } = await llm.structured(ShotListSchema, req("any script"));
    expect(repairs).toBe(0);
    expect(value.shots.length).toBeGreaterThanOrEqual(3);
    expect(checkShotList(value)).toEqual([]);
  });

  it("repairs a forced invalid reply (bad character reference) using the error message", async () => {
    const llm = new LlmClient(new FixtureTransport(fixtures));
    const { value, repairs } = await llm.structured(ShotListSchema, req("script [fixture:invalid-first]"));
    expect(repairs).toBe(1);
    expect(checkShotList(value)).toEqual([]);
  });

  it("puts the validation errors into the repair prompt", async () => {
    const t = scripted(["not json at all", '{"title": 5}', '{"title": "x"}']);
    const llm = new LlmClient(t);
    await expect(llm.structured(ShotListSchema, req("script"))).rejects.toBeInstanceOf(LlmOutputError);
    expect(t.calls).toHaveLength(4); // 1 resend of the non-JSON reply + 1 try + max 2 repairs
    expect(t.calls[1]).toBe("script"); // the unparseable reply is resent unchanged, not repaired
    expect(t.calls[2]).toContain("title");
  });

  it("resends a non-JSON reply twice before it counts as a repair", async () => {
    const { z } = await import("zod");
    const ok = new LlmClient(scripted(["", "cut off {", '{"a":1}']));
    const r = await ok.structured(z.object({ a: z.number() }), { purpose: "t", system: "s", prompt: "p" });
    expect(r).toMatchObject({ value: { a: 1 }, repairs: 0 });
    const t = scripted(["", "", "", '{"a":1}']);
    const r2 = await new LlmClient(t).structured(z.object({ a: z.number() }), { purpose: "t", system: "s", prompt: "p" });
    expect(r2.repairs).toBe(1);
    expect(t.calls[3]).toContain("not valid JSON");
  });

  it("lenient (Round 2c): checks still failing after the repairs return the last valid reply with the problems, never a throw", async () => {
    const { z } = await import("zod");
    const schema = z.object({ a: z.number() });
    const check = (v: { a: number }) => (v.a > 1 ? ["a is too big"] : []);
    const r = await new LlmClient(scripted(['{"a":5}'])).structured(schema, { purpose: "t", system: "s", prompt: "p", check, lenient: true });
    expect(r).toMatchObject({ value: { a: 5 }, unresolved: ["a is too big"] });
    // without lenient it still throws; a reply that never matched the schema throws even when lenient
    await expect(new LlmClient(scripted(['{"a":5}'])).structured(schema, { purpose: "t", system: "s", prompt: "p", check })).rejects.toBeInstanceOf(LlmOutputError);
    await expect(new LlmClient(scripted(['{"a":"x"}'])).structured(schema, { purpose: "t", system: "s", prompt: "p", check, lenient: true })).rejects.toBeInstanceOf(LlmOutputError);
  });

  it("strips markdown fences around JSON", async () => {
    const llm = new LlmClient(scripted(['```json\n{"a":1}\n```']));
    const { z } = await import("zod");
    expect((await llm.structured(z.object({ a: z.number() }), { purpose: "t", system: "s", prompt: "p" })).value).toEqual({ a: 1 });
  });

  it("records every call and lets the budget hook stop a call", async () => {
    const records: LlmCallRecord[] = [];
    let spent = 0;
    const llm = new LlmClient(
      scripted(["bad", "bad", "bad"]),
      {
        beforeCall: async () => {
          if (spent >= 0.0002) throw new BudgetExceededError(spent, 0.0002);
        },
        afterCall: async (r) => {
          records.push(r);
          spent += r.costUsd;
        },
      },
      { inputPerMTok: 1, outputPerMTok: 2 }, // 100 in + 50 out = $0.0002 per call
    );
    await expect(llm.structured(ShotListSchema, req("x"))).rejects.toBeInstanceOf(BudgetExceededError);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ ok: false, inputTokens: 100, outputTokens: 50 });
  });
});

describe("redact", () => {
  it("masks API keys and bearer tokens", () => {
    const out = redact("key AIzaSyA1234567890abcdefghijklmnopqrstuv and Bearer abc.def-123");
    expect(out).not.toContain("AIza");
    expect(out).not.toContain("abc.def");
  });
});

describe("Gemini response schema", () => {
  it("keeps shape, types, enums and required fields, drops bounds Gemini rejects as 'too many states'", async () => {
    const { stripBounds } = await import("./client");
    const s = stripBounds({ type: "object", required: ["a"], properties: { a: { type: "array", maxItems: 10, items: { type: "string", maxLength: 40, enum: ["x", "y"] } }, n: { type: "integer", minimum: 3, maximum: 8, default: 5 } } }) as Record<string, any>;
    expect(s).toEqual({ type: "object", required: ["a"], properties: { a: { type: "array", items: { type: "string", enum: ["x", "y"] } }, n: { type: "integer" } } });
  });
});
