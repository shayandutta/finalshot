import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { RoutedTransport } from "./claude";
import { LlmClient } from "./client";
import { appendClaudeSpend, CHAIN_JUDGE_PURPOSES, claudeSpentUsd, judgeRoutes } from "./factory";
import { isJudgePurpose } from "./gemini";
import { FACE_MATCH_PURPOSE } from "./prompts/faceMatch";
import { ChainTransport, MemoryExhaustionStore } from "./quota";
import { QuotaExceededError, type LlmTransport } from "./types";

/**
 * Leftovers L1 (2026-11-26): the keyframe gate's product, realism and face judges run on the judge chain like the
 * keyframe judge and the text read-back: flash -> flash-lite -> Claude (its daily cap), shared quota marks, all out =
 * QuotaExceededError (the worker turns it into JudgeQuotaError: the keyframe waits). Fakes only, no network.
 */
const NEW = ["product_check", "crowd_check", "traffic_check", "signage_check", FACE_MATCH_PURPOSE] as const;
const daily = () => Object.assign(new QuotaExceededError("429 GenerateRequestsPerDayPerProjectPerModel-FreeTier"), { status: 429 });
const Reply = z.object({ ok: z.boolean() });

function link(model: string, calls: string[], errors: Error[] = []): LlmTransport {
  const queue = [...errors];
  return { name: model, complete: async (r) => { calls.push(`${model}:${r.purpose}`); const e = queue.shift(); if (e) throw e; return { text: '{"ok":true}', inputTokens: 1, outputTokens: 1, model }; } };
}
function routed(links: { model: string; t: LlmTransport }[], plain: string[]) {
  const store = new MemoryExhaustionStore();
  const chain = new ChainTransport(links.map((l) => ({ model: l.model, transport: l.t })), store);
  const gemini: LlmTransport = { name: "gemini", complete: async (r) => { plain.push(r.purpose); return { text: '{"ok":true}', inputTokens: 1, outputTokens: 1, model: "plain" }; } };
  return { transport: new RoutedTransport(gemini, judgeRoutes(chain)), store };
}
const ask = (purpose: string) => ({ purpose, system: "judge", prompt: "look", images: [{ mimeType: "image/png", data: Buffer.from("png") }] });

describe("Leftovers L1: product, realism and face judges on the judge chain", () => {
  it("all five are chain purposes (and judge purposes: minimal thinking)", () => {
    for (const p of NEW) {
      expect(CHAIN_JUDGE_PURPOSES).toContain(p);
      expect(isJudgePurpose(p)).toBe(true);
    }
  });

  it.each(NEW)("%s: never the plain Gemini transport; flash out -> flash-lite, flash marked out (zero calls next time)", async (purpose) => {
    const calls: string[] = [], plain: string[] = [];
    const { transport, store } = routed([{ model: "flash", t: link("flash", calls, [daily()]) }, { model: "flash-lite", t: link("flash-lite", calls) }], plain);
    const r = await new LlmClient(transport).structured(Reply, ask(purpose));
    expect(r.model).toBe("flash-lite");
    expect(calls).toEqual([`flash:${purpose}`, `flash-lite:${purpose}`]);
    expect(plain).toEqual([]);
    expect(await store.until("flash")).not.toBeNull();
    calls.length = 0;
    await new LlmClient(transport).structured(Reply, ask(purpose));
    expect(calls).toEqual([`flash-lite:${purpose}`]);
  });

  it.each(NEW)("%s: both Gemini models out -> the Claude link answers", async (purpose) => {
    const calls: string[] = [];
    const { transport } = routed([{ model: "flash", t: link("flash", calls, [daily()]) }, { model: "flash-lite", t: link("flash-lite", calls, [daily()]) }, { model: "claude-sonnet-5-5", t: link("claude-sonnet-5-5", calls) }], []);
    expect((await new LlmClient(transport).structured(Reply, ask(purpose))).model).toBe("claude-sonnet-5-5");
  });

  it.each(NEW)("%s: every judge model out -> QuotaExceededError 'waiting for judge quota' with a resume time", async (purpose) => {
    const { transport } = routed([{ model: "flash", t: link("flash", [], [daily()]) }, { model: "flash-lite", t: link("flash-lite", [], [daily()]) }], []);
    const err = await new LlmClient(transport).structured(Reply, ask(purpose)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(QuotaExceededError);
    expect((err as Error).message).toMatch(/waiting for judge quota/);
    expect((err as QuotaExceededError).retryAfterMs).toBeGreaterThan(0);
  });

  it("the Claude judge's daily cap counts product, realism and face reads", () => {
    const file = join(mkdtempSync(join(tmpdir(), "ledger-")), "ledger.jsonl");
    const spend = (purpose: string, costUsd: number) => appendClaudeSpend({ purpose, model: "claude-sonnet-5-5", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, schemaFallback: false }, file);
    for (const p of NEW) spend(p, 0.1);
    spend("story", 1);
    expect(claudeSpentUsd(file, undefined, CHAIN_JUDGE_PURPOSES)).toBeCloseTo(0.5, 9);
  });
});
