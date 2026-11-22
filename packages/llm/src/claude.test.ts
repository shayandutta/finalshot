import Anthropic from "@anthropic-ai/sdk";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ClaudeTransport, RoutedTransport, claudeCostUsd, strictSchema, type ClaudeSpend } from "./claude";
import { appendClaudeSpend, claudeSpentUsd } from "./factory";
import { BudgetExceededError, type LlmTransport } from "./types";

/** A fake Anthropic client: records each request, answers from a list (or throws). No network. */
function fake(replies: Array<Partial<Anthropic.Beta.BetaMessage> | Error>) {
  const calls: Record<string, unknown>[] = [];
  const client = {
    beta: {
      messages: {
        create: async (params: Record<string, unknown>) => {
          calls.push(params);
          const r = replies.shift()!;
          if (r instanceof Error) throw r;
          return { model: "claude-sonnet-5-5", stop_reason: "end_turn", stop_details: null, content: [{ type: "text", text: '{"ok":true}' }],
            usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 4000, cache_creation_input_tokens: 0 }, ...r };
        },
      },
    },
  } as unknown as Pick<Anthropic, "beta">;
  return { client, calls };
}
const req = { purpose: "shotlist", system: "long stable system prompt", prompt: "plan this", attempt: 0, jsonSchema: { type: "object", properties: { a: { type: "object", properties: { b: { type: "string" } } } }, required: ["a"] } };

describe("Claude planner transport", () => {
  it("sends the system prompt as a cache breakpoint, a closed JSON schema, refusal fallbacks; reports $ from usage", async () => {
    const f = fake([{}]);
    const spends: ClaudeSpend[] = [];
    const t = new ClaudeTransport({ model: "claude-sonnet-5-5", client: f.client, onSpend: (s) => spends.push(s) });
    const res = await t.complete(req);
    const p = f.calls[0] as { system: { cache_control: unknown }[]; fallbacks: string; output_config: { effort: string; format: { schema: { additionalProperties: boolean; properties: { a: { additionalProperties: boolean } } } } } };
    expect(p.system[0]!.cache_control).toEqual({ type: "ephemeral" });
    expect(p.fallbacks).toBe("default");
    expect(p.output_config.effort).toBe("medium");
    expect(p.output_config.format.schema.additionalProperties).toBe(false);
    expect(p.output_config.format.schema.properties.a.additionalProperties).toBe(false);
    // 1000 in x $2 + 4000 cache reads x $0.10 + 500 out x $10, per million
    expect(res.costUsd).toBeCloseTo((1000 * 2 + 4000 * 0.1 + 500 * 10) / 1e6, 9);
    expect(spends[0]).toMatchObject({ purpose: "shotlist", inputTokens: 1000, cacheReadTokens: 4000, outputTokens: 500, schemaFallback: false });
  });

  it("a schema the API rejects is retried as plain JSON (counted), anything else is thrown", async () => {
    const bad = new Anthropic.BadRequestError(400, { error: { message: "output_config.format.schema: too many optional properties" } }, "output_config.format.schema: too many optional properties", new Headers());
    const f = fake([bad, {}]);
    const t = new ClaudeTransport({ model: "claude-sonnet-5-5", client: f.client });
    await t.complete(req);
    expect(t.schemaFallbacks).toBe(1);
    expect((f.calls[1] as { output_config: { format?: unknown } }).output_config.format).toBeUndefined();
  });

  it("a refusal of the whole chain is an error, never an empty plan", async () => {
    const t = new ClaudeTransport({ model: "claude-sonnet-5-5", client: fake([{ stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber", explanation: null } as never, content: [] }]).client });
    await expect(t.complete(req)).rejects.toThrow(/declined/);
  });

  it("stops at the cap before calling", async () => {
    const f = fake([{}]);
    const t = new ClaudeTransport({ model: "claude-sonnet-5-5", client: f.client, capUsd: 5, spentUsd: () => 5.01 });
    await expect(t.complete(req)).rejects.toBeInstanceOf(BudgetExceededError);
    expect(f.calls).toHaveLength(0);
  });

  it("routes the planning steps to Claude and everything else (judging) to the default", async () => {
    const seen: string[] = [];
    const mk = (name: string): LlmTransport => ({ name, complete: async (r) => { seen.push(`${name}:${r.purpose}:${r.model ?? ""}`); return { text: "{}", inputTokens: 0, outputTokens: 0, model: name }; } });
    const t = new RoutedTransport(mk("gemini"), { shotlist: mk("claude") });
    await t.complete({ ...req, model: "gemini-3.5-flash" });
    await t.complete({ ...req, purpose: "continuity", model: "gemini-3.5-flash" });
    expect(seen).toEqual(["claude:shotlist:", "gemini:continuity:gemini-3.5-flash"]);
  });

  it("closes every object in the schema and prices usage", () => {
    expect(strictSchema({ type: "array", items: { type: "object", properties: {} } })).toEqual({ type: "array", items: { type: "object", properties: {}, additionalProperties: false } });
    expect(claudeCostUsd("claude-sonnet-5-5", { input_tokens: 1e6, output_tokens: 0 })).toBe(2);
  });

  it("every call lands in the spend ledger; the cap reads Claude's total from it", () => {
    const file = join(mkdtempSync(join(tmpdir(), "ledger-")), "ledger.jsonl");
    appendClaudeSpend({ purpose: "story", model: "claude-sonnet-5-5", inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.25, schemaFallback: false }, file);
    appendClaudeSpend({ purpose: "shotlist", model: "claude-sonnet-5-5", inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.5, schemaFallback: false }, file);
    expect(claudeSpentUsd(file)).toBeCloseTo(0.75, 9);
    const line = JSON.parse(readFileSync(file, "utf8").split("\n")[0]!);
    expect(line).toMatchObject({ app: "anthropic", item: "story (claude-sonnet-5-5)", jobUsd: 0.25, source: "Claude API usage" });
    expect(JSON.stringify(line)).not.toMatch(/sk-ant|api[_-]?key/i);
  });
});

describe("quota fallback: Gemini first, Claude when Gemini is out of quota or overloaded", async () => {
  const { FallbackTransport, isGeminiUnavailable } = await import("./claude");
  const { QuotaExceededError } = await import("./types");
  const reply = (model: string) => ({ text: "{}", inputTokens: 0, outputTokens: 0, model });
  it("a quota or 503 error goes to the fallback; the primary is asked with quickFail; the answering model is reported", async () => {
    const seen: unknown[] = [];
    for (const err of [new QuotaExceededError("Gemini quota"), Object.assign(new Error('{"error":{"code":503,"status":"UNAVAILABLE"}}'), { status: 503 })]) {
      const notes: string[] = [];
      const t = new FallbackTransport(
        { name: "gemini", complete: async (r) => { seen.push(r.quickFail); throw err; } },
        { name: "claude", complete: async (r) => reply(`claude for ${r.purpose}`) },
        (purpose) => notes.push(purpose),
      );
      expect((await t.complete(req)).model).toBe("claude for shotlist");
      expect(notes).toEqual(["shotlist"]);
    }
    expect(seen).toEqual([true, true]);
  });
  it("when the fallback fails too, the error names both: Gemini out AND the Claude cap (class kept)", async () => {
    const t = new FallbackTransport(
      { name: "gemini", complete: async () => { throw new QuotaExceededError("gemini-3.5-flash is out until 2026-11-23T08:00 UTC: daily quota"); } },
      new ClaudeTransport({ model: "claude-sonnet-5-5", client: fake([{}]).client, capUsd: 0.5, spentUsd: () => 4.194 }),
    );
    const err = await t.complete(req).catch((e) => e);
    expect(err).toBeInstanceOf(BudgetExceededError);
    expect(err.message).toMatch(/Gemini is unavailable \(gemini-3.5-flash is out until .*daily quota\)/);
    expect(err.message).toMatch(/Claude daily cap reached \(all projects, today, CLAUDE_MAX_USD\): \$4.1940 of \$0.5/);
    expect(err.message).not.toMatch(/for this project/);
  });
  it("Gemini 503 + Claude capped: retries Gemini WITHOUT quickFail (its own backoff) and returns its answer", async () => {
    const asked: unknown[] = [];
    let n = 0;
    const t = new FallbackTransport(
      { name: "gemini", complete: async (r) => { asked.push(r.quickFail); if (n++ === 0) throw Object.assign(new Error('{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}'), { status: 503 }); return reply("gemini-3.5-flash-lite"); } },
      new ClaudeTransport({ model: "claude-sonnet-5-5", client: fake([{}]).client, capUsd: 0.5, spentUsd: () => 4.194 }),
    );
    expect((await t.complete(req)).model).toBe("gemini-3.5-flash-lite");
    expect(asked).toEqual([true, undefined]);
  });
  it("Gemini QUOTA + Claude capped: no Gemini retry (the model is out until the reset)", async () => {
    let calls = 0;
    const t = new FallbackTransport(
      { name: "gemini", complete: async () => { calls++; throw new QuotaExceededError("gemini-3.5-flash is out until 2026-11-23T08:00 UTC: daily quota"); } },
      new ClaudeTransport({ model: "claude-sonnet-5-5", client: fake([{}]).client, capUsd: 0.5, spentUsd: () => 4.194 }),
    );
    await expect(t.complete(req)).rejects.toBeInstanceOf(BudgetExceededError);
    expect(calls).toBe(1);
  });
  it("any other error is thrown, never hidden by the fallback", async () => {
    const t = new FallbackTransport({ name: "gemini", complete: async () => { throw new Error("400 bad request"); } }, { name: "claude", complete: async () => reply("claude") });
    await expect(t.complete(req)).rejects.toThrow(/400/);
    expect(isGeminiUnavailable(new Error("400 bad request"))).toBe(false);
  });
});
