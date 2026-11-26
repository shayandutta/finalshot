import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TextReadingSchema } from "@frameloop/shared";
import { RoutedTransport } from "./claude";
import { LlmClient } from "./client";
import { appendClaudeSpend, appendInvalidReply, CHAIN_JUDGE_PURPOSES, claudeSpentUsd, judgeRoutes } from "./factory";
import { ChainTransport, MemoryExhaustionStore } from "./quota";
import { TEXT_READ_SYSTEM, textReadPrompt } from "./prompts/textCheck";
import { LlmOutputError, QuotaExceededError, type LlmTransport } from "./types";

/**
 * Gap #4 (2026-11-26): the text read-back (textread, purpose "text_read") runs on the judge chain like the keyframe
 * judge: flash -> flash-lite -> Claude, a model known to be out gets zero calls, all out = QuotaExceededError (the job
 * waits). Fakes only, no network.
 */
const daily = () => Object.assign(new QuotaExceededError("429 GenerateRequestsPerDayPerProjectPerModel-FreeTier"), { status: 429 });
const READ = JSON.stringify({ items: [{ text: "EXCHANGE YOUR WEIGHT", where: "a shop sign" }] });

/** One fake transport per chain link: throws its queued errors, then answers `reply`. */
function link(model: string, calls: string[], opts: { errors?: Error[]; reply?: string } = {}): LlmTransport {
  const errors = [...(opts.errors ?? [])];
  return { name: model, complete: async (r) => { calls.push(`${model}:${r.purpose}`); const e = errors.shift(); if (e) throw e; return { text: opts.reply ?? READ, inputTokens: 1, outputTokens: 1, model }; } };
}

function routed(links: { model: string; t: LlmTransport }[], fallbackCalls: string[]) {
  const store = new MemoryExhaustionStore();
  const chain = new ChainTransport(links.map((l) => ({ model: l.model, transport: l.t })), store);
  const plain: LlmTransport = { name: "gemini", complete: async (r) => { fallbackCalls.push(`plain:${r.purpose}`); return { text: READ, inputTokens: 1, outputTokens: 1, model: "flash" }; } };
  return { transport: new RoutedTransport(plain, judgeRoutes(chain)), store };
}

const ask = { purpose: "text_read", system: TEXT_READ_SYSTEM, prompt: textReadPrompt(["sign"]), images: [{ mimeType: "image/png", data: Buffer.from("png") }], model: "pinned-judge" };

describe("gap #4: the text read-back on the judge chain", () => {
  it("text_read is a chain purpose next to the keyframe judge; other judges stay where they were", () => {
    expect([...CHAIN_JUDGE_PURPOSES]).toEqual(["continuity", "text_read"]);
    expect(Object.keys(judgeRoutes({ name: "x", complete: async () => { throw new Error("unused"); } }))).toEqual(["continuity", "text_read"]);
  });

  it("flash out of daily quota: exactly one flash call, flash-lite reads the frame; the reply is schema-validated", async () => {
    const calls: string[] = [], plain: string[] = [];
    const { transport, store } = routed([{ model: "flash", t: link("flash", calls, { errors: [daily()] }) }, { model: "flash-lite", t: link("flash-lite", calls) }], plain);
    const r = await new LlmClient(transport).structured(TextReadingSchema, ask);
    expect(r.model).toBe("flash-lite");
    expect(r.value.items[0]!.text).toBe("EXCHANGE YOUR WEIGHT");
    expect(calls).toEqual(["flash:text_read", "flash-lite:text_read"]);
    expect(plain).toEqual([]); // never the plain (unchained) Gemini transport
    expect(await store.until("flash")).not.toBeNull(); // marked out: the next read skips it with zero calls
    calls.length = 0;
    await new LlmClient(transport).structured(TextReadingSchema, ask);
    expect(calls).toEqual(["flash-lite:text_read"]);
  });

  it("every judge model out: QuotaExceededError 'waiting for judge quota' (the keyframe job waits, never passes unread)", async () => {
    const calls: string[] = [];
    const { transport } = routed([{ model: "flash", t: link("flash", calls, { errors: [daily()] }) }, { model: "flash-lite", t: link("flash-lite", calls, { errors: [daily()] }) }], []);
    const err = await new LlmClient(transport).structured(TextReadingSchema, ask).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(QuotaExceededError);
    expect((err as Error).message).toMatch(/waiting for judge quota/);
    expect((err as QuotaExceededError).retryAfterMs).toBeGreaterThan(0);
  });

  it("an invalid reply is recorded raw (purpose, model, attempt, errors) before the repair; still invalid -> LlmOutputError", async () => {
    const calls: string[] = [];
    const bad = '{"items":[{"words":"EXCHANGE"}]}';
    const { transport } = routed([{ model: "flash", t: link("flash", calls, { reply: bad }) }], []);
    const dir = mkdtempSync(join(tmpdir(), "replies-"));
    const llm = new LlmClient(transport, { onInvalid: (r) => appendInvalidReply(r, dir) });
    const err = await llm.structured(TextReadingSchema, ask).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmOutputError);
    const lines = readdirSync(dir).flatMap((f) => readFileSync(join(dir, f), "utf8").trim().split("\n")).map((l) => JSON.parse(l) as { purpose: string; model: string; text: string; errors: string[]; attempt: number });
    expect(lines).toHaveLength(3); // the first reply + 2 repairs, each raw
    expect(lines[0]).toMatchObject({ purpose: "text_read", model: "flash", text: bad, attempt: 0 });
    expect(lines[0]!.errors.join(" ")).toMatch(/items\.0\.text/);
  });

  it("the Claude judge cap counts text reads too", () => {
    const file = join(mkdtempSync(join(tmpdir(), "ledger-")), "ledger.jsonl");
    const spend = (purpose: string, costUsd: number) => appendClaudeSpend({ purpose, model: "claude-sonnet-5-5", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, schemaFallback: false }, file);
    spend("continuity", 0.5);
    spend("text_read", 0.25);
    spend("story", 1);
    expect(claudeSpentUsd(file, undefined, CHAIN_JUDGE_PURPOSES)).toBeCloseTo(0.75, 9);
    expect(claudeSpentUsd(file, undefined, "continuity")).toBeCloseTo(0.5, 9);
  });
});
