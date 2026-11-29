import { describe, expect, it } from "vitest";
import { z } from "zod";
import { LlmClient } from "./client";
import { FLASH_ONLY_RETRY, judgeChainLinks, judgeChainMode, type LlmConfig } from "./factory";
import { ChainTransport, MemoryExhaustionStore } from "./quota";
import { QuotaExceededError, type LlmTransport } from "./types";

/** JUDGE_CHAIN=flash (2026-11-29): fakes only, no network. Flag off = today's chain. */
const cfg: LlmConfig = { LLM_PROVIDER: "gemini", GEMINI_API_KEY: "", GEMINI_TEXT_MODEL: "gemini-3.5-flash-lite", GEMINI_VISION_MODEL: "gemini-3.5-flash", GEMINI_JUDGE_FALLBACK_MODEL: "gemini-3.5-flash-lite" };
const fake: LlmTransport = { name: "fake", complete: async () => ({ text: "{}", inputTokens: 1, outputTokens: 1, model: "x" }) };
const claudeFor = (model: string): LlmTransport => ({ ...fake, name: model });
const Reply = z.object({ ok: z.boolean() });
const ask = { purpose: "continuity", system: "judge", prompt: "look", images: [{ mimeType: "image/png", data: Buffer.from("png") }] };
const perMinute = () => new QuotaExceededError("429 GenerateRequestsPerMinutePerProjectPerModel", 3000);

function link(model: string, calls: string[], errors: Error[] = []): LlmTransport {
  const queue = [...errors];
  return { name: model, complete: async () => { calls.push(model); const e = queue.shift(); if (e) throw e; return { text: '{"ok":true}', inputTokens: 1, outputTokens: 1, model }; } };
}

describe("JUDGE_CHAIN", () => {
  it("mode: 'flash' only when set (config first, then env); anything else = default", () => {
    expect(judgeChainMode({}, {})).toBe("default");
    expect(judgeChainMode({}, { JUDGE_CHAIN: "flash" })).toBe("flash");
    expect(judgeChainMode({ JUDGE_CHAIN: " FLASH " }, {})).toBe("flash");
    expect(judgeChainMode({}, { JUDGE_CHAIN: "lite" })).toBe("default");
  });

  it("flag off: flash -> flash-lite -> Claude (unchanged, no retry policy)", () => {
    const links = judgeChainLinks(cfg, fake, claudeFor, {});
    expect(links.map((l) => l.model)).toEqual(["gemini-3.5-flash", "gemini-3.5-flash-lite", "claude-sonnet-5-5"]);
    expect(links.some((l) => l.shortRetry)).toBe(false);
    expect(links[2]!.capUsd).toBe(3);
  });

  it("flag on: flash -> Claude only (lite skipped), flash retries in place, Claude keeps its cap", () => {
    const links = judgeChainLinks(cfg, fake, claudeFor, { JUDGE_CHAIN: "flash", JUDGE_CLAUDE_DAILY_CAP_USD: "2" });
    expect(links.map((l) => l.model)).toEqual(["gemini-3.5-flash", "claude-sonnet-5-5"]);
    expect(links[0]!.shortRetry).toEqual(FLASH_ONLY_RETRY);
    expect(links[1]!.capUsd).toBe(2);
    expect(judgeChainLinks(cfg, fake, undefined, { JUDGE_CHAIN: "flash" }).map((l) => l.model)).toEqual(["gemini-3.5-flash"]);
  });

  it("flag on: a 429 on flash is retried on flash (never lite, never Claude) after a short wait", async () => {
    const calls: string[] = [], waits: number[] = [];
    const chain = new ChainTransport([
      { model: "flash", transport: link("flash", calls, [perMinute()]), shortRetry: { ...FLASH_ONLY_RETRY } },
      { model: "claude", transport: link("claude", calls), capUsd: 3, spentUsd: () => 0 },
    ], new MemoryExhaustionStore(), { sleep: async (ms) => { waits.push(ms); } });
    expect((await new LlmClient(chain).structured(Reply, ask)).model).toBe("flash");
    expect(calls).toEqual(["flash", "flash"]);
    expect(waits).toEqual([3000]);
  });

  it("flag on: flash still limited after its retries -> Claude (the outage fallback), flash out for 60 s only", async () => {
    const calls: string[] = [];
    let now = 1_000_000;
    const store = new MemoryExhaustionStore(() => now);
    const chain = new ChainTransport([
      { model: "flash", transport: link("flash", calls, [perMinute(), perMinute(), perMinute()]), shortRetry: { ...FLASH_ONLY_RETRY } },
      { model: "claude", transport: link("claude", calls), capUsd: 3, spentUsd: () => 0 },
    ], store, { now: () => now, sleep: async () => undefined });
    expect((await new LlmClient(chain).structured(Reply, ask)).model).toBe("claude");
    expect(calls).toEqual(["flash", "flash", "flash", "claude"]);
    expect(await store.until("flash")).toBe(now + FLASH_ONLY_RETRY.markMs);
    now += FLASH_ONLY_RETRY.markMs + 1;
    expect(await store.until("flash")).toBeNull();
  });

  it("flag on: an old free-tier 'out until midnight' mark on flash is ignored (no cooldown wait)", async () => {
    const calls: string[] = [];
    const store = new MemoryExhaustionStore();
    await store.mark("flash", Date.now() + 8 * 3600_000, "free-tier daily");
    const on = new ChainTransport([{ model: "flash", transport: link("flash", calls), shortRetry: { ...FLASH_ONLY_RETRY } }], store);
    expect((await new LlmClient(on).structured(Reply, ask)).model).toBe("flash");
    // flag off: the same mark still skips flash (today's behaviour)
    const off = new ChainTransport([{ model: "flash", transport: link("flash", calls) }, { model: "lite", transport: link("lite", calls) }], store);
    expect((await new LlmClient(off).structured(Reply, ask)).model).toBe("lite");
  });
});
