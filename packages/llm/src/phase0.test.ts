/**
 * PHASE 0 planner fixes (2026-11-22), red then green. Fixtures in fixtures/llm/reconstructed/ are
 * RECONSTRUCTED from the recorded error text: the raw replies of the Claude A/B were never stored.
 */
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkShotList, normalizeShotListJson, ShotListSchema } from "@frameloop/shared";
import { ClaudeTransport } from "./claude";
import { LlmClient, validate } from "./client";
import { MemoryExhaustionStore, ModelExhaustedError } from "./quota";
import type { LlmTransport } from "./types";

const fixture = (name: string) => readFileSync(join(process.cwd(), "../../fixtures/llm/reconstructed", name), "utf8");

describe("phase 0: the duration check is not a repair-loop check (code assigns lengths)", () => {
  it("a 14-shot structure plan with the model's default 5 s each is NOT rejected for '70 s > 60 s'", () => {
    const plan = ShotListSchema.parse(JSON.parse(fixture("structure-14-shots-default-durations.json")));
    expect(checkShotList(plan, { story: true, durations: false }).filter((e) => /total duration/.test(e))).toEqual([]);
  });
});

describe("phase 0: enum synonyms are normalised before validation", () => {
  it("'eye-level', 'close-up', 'push in', 'three-quarter', 'Low Angle', 'Medium Shot' validate", () => {
    const r = validate(ShotListSchema, fixture("enum-synonyms.json"), undefined, normalizeShotListJson);
    expect(r.errors).toEqual([]);
    expect(r.value!.shots.map((s) => [s.angle, s.camera, s.cameraMove, s.facing])).toEqual([["eye_level", "close", "dolly_in", "side"], ["low", "medium", "handheld", "side"]]);
  });
});

/** A fake Anthropic client: errors or answers in order, recording each request. */
function fakeClaude(steps: Array<Error | string>) {
  const calls: Record<string, unknown>[] = [];
  const client = { beta: { messages: { create: async (p: Record<string, unknown>) => {
    calls.push(p);
    const s = steps.shift()!;
    if (s instanceof Error) throw s;
    return { model: "claude-sonnet-5-5", stop_reason: "end_turn", stop_details: null, content: [{ type: "text", text: s }], usage: { input_tokens: 10, output_tokens: 5 } };
  } } } } as unknown as Pick<Anthropic, "beta">;
  return { client, calls };
}
const bad = (msg: string, status = 400) => new Anthropic.BadRequestError(status, { error: { message: msg } }, msg, new Headers());

describe("phase 0: the Claude fallback carries the schema as text, and the rejection is reported", () => {
  it("schema rejected -> the retry prompt contains the JSON Schema; the rejection message reaches onSchemaRejected", async () => {
    const f = fakeClaude([bad("output_config.format.schema: Too many optional parameters"), '{"a":"x"}']);
    const rejected: string[] = [];
    const t = new ClaudeTransport({ model: "claude-sonnet-5-5", client: f.client, onSchemaRejected: (m) => rejected.push(m) });
    await t.complete({ purpose: "shotlist", system: "s", prompt: "plan it", attempt: 0, jsonSchema: { type: "object", properties: { a: { type: "string", enum: ["x"] } }, required: ["a"] } });
    const second = f.calls[1] as { messages: { content: { type: string; text?: string }[] }[] };
    const text = second.messages[0]!.content.find((c) => c.type === "text")!.text!;
    expect(text).toMatch(/JSON Schema/);
    expect(text).toContain('"enum":["x"]');
    expect(rejected[0]).toMatch(/Too many optional parameters/);
  });
});

describe("phase 0: an Anthropic billing / credit error is 'quota out' (registry, pause, no retry)", () => {
  it("credit balance too low -> one call, ModelExhaustedError, the model marked out", async () => {
    const f = fakeClaude([bad("Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.")]);
    const store = new MemoryExhaustionStore();
    const t = new ClaudeTransport({ model: "claude-sonnet-5-5", client: f.client, store });
    const err = await t.complete({ purpose: "shotlist", system: "s", prompt: "p", attempt: 0 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelExhaustedError);
    expect(f.calls).toHaveLength(1);
    expect(await store.until("claude-sonnet-5-5")).not.toBeNull();
  });
});

describe("phase 0: every invalid reply is recorded (purpose, model, attempt, text, errors)", () => {
  it("onInvalid gets the raw text of each rejected reply", async () => {
    const replies = ["not json", '{"title": 5}'];
    const t: LlmTransport = { name: "x", complete: async () => ({ text: replies.shift() ?? '{"title":"ok"}', inputTokens: 0, outputTokens: 0, model: "m1" }) };
    const seen: { purpose: string; model: string; attempt: number; text: string; errors: string[] }[] = [];
    const { z } = await import("zod");
    await new LlmClient(t, { onInvalid: (r) => seen.push(r) }).structured(z.object({ title: z.string() }), { purpose: "shotlist", system: "s", prompt: "p" });
    expect(seen.map((s) => [s.purpose, s.model, s.text])).toEqual([["shotlist", "m1", "not json"], ["shotlist", "m1", '{"title": 5}']]);
    expect(seen[1]!.errors.join(" ")).toMatch(/title/);
  });
});

describe("Claude caps come from .env when the app's parsed env lacks them", async () => {
  const { claudeCaps } = await import("./factory");
  it("CLAUDE_MAX_USD=0.5 and JUDGE_CLAUDE_DAILY_CAP_USD=0.4 are read, not the $8 / $3 defaults", () => {
    expect(claudeCaps({}, { CLAUDE_MAX_USD: "0.5", JUDGE_CLAUDE_DAILY_CAP_USD: "0.4" })).toEqual({ total: 0.5, judge: 0.4 });
    expect(claudeCaps({}, {})).toEqual({ total: 8, judge: 3 });
    expect(claudeCaps({ CLAUDE_MAX_USD: 1 }, { CLAUDE_MAX_USD: "0.5" }).total).toBe(1);
  });
});
