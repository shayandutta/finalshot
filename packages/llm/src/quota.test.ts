import { describe, expect, it } from "vitest";
import { GeminiTransport } from "./gemini";
import { ChainTransport, MemoryExhaustionStore, RedisExhaustionStore, nextPacificMidnight, is429Daily, type RedisLike } from "./quota";
import { QuotaExceededError, type LlmRequest, type LlmTransport } from "./types";

const req: LlmRequest = { purpose: "continuity", system: "s", prompt: "p", attempt: 0 };
const daily = Object.assign(new Error('{"error":{"code":429,"message":"quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier","status":"RESOURCE_EXHAUSTED"}}'), { status: 429 });

/** A fake Gemini API: per model, a list of errors to throw before answering. */
function gemini(store: MemoryExhaustionStore | RedisExhaustionStore, errors: Record<string, Error[]>) {
  const calls: string[] = [];
  const t = new GeminiTransport({
    apiKey: "k", textModel: "flash-lite", visionModel: "flash", store, sleep: async () => undefined,
    generateContent: async (args) => {
      const model = (args as { model: string }).model;
      calls.push(model);
      const e = errors[model]?.shift();
      if (e) throw e;
      return { text: '{"ok":true}', usageMetadata: {} };
    },
  });
  return { t, calls };
}
const claude = (calls: string[], fail = 0): LlmTransport => ({
  name: "claude", complete: async (r) => { calls.push(r.model ?? "claude"); if (fail-- > 0) throw new Error("claude 500"); return { text: "{}", inputTokens: 0, outputTokens: 0, model: "claude-sonnet-5-5" }; },
});

describe("judge chain: flash -> flash-lite -> sonnet, zero calls to a model known to be out", () => {
  it("a daily 429 on flash: exactly 1 flash call, then flash-lite answers", async () => {
    const store = new MemoryExhaustionStore();
    const g = gemini(store, { flash: [daily] });
    const chain = new ChainTransport([{ model: "flash", transport: g.t }, { model: "flash-lite", transport: g.t }], store);
    expect((await chain.complete(req)).model).toBe("flash-lite");
    await chain.complete(req);
    expect(g.calls).toEqual(["flash", "flash-lite", "flash-lite"]);
  });

  it("both Gemini models out: sonnet answers (and is called only then)", async () => {
    const store = new MemoryExhaustionStore();
    const g = gemini(store, { flash: [daily], "flash-lite": [daily] });
    const paid: string[] = [];
    const chain = new ChainTransport([{ model: "flash", transport: g.t }, { model: "flash-lite", transport: g.t }, { model: "claude-sonnet-5-5", transport: claude(paid), capUsd: 3, spentUsd: () => 0 }], store);
    expect((await chain.complete(req)).model).toBe("claude-sonnet-5-5");
    expect(g.calls).toEqual(["flash", "flash-lite"]);
    expect(paid).toEqual(["claude-sonnet-5-5"]);
  });

  it("the registry survives a worker restart (Redis): a new process skips the exhausted model with no call", async () => {
    const kv = new Map<string, { v: string; exp: number }>();
    const redis: RedisLike = { get: async (k) => (kv.get(k) && kv.get(k)!.exp > Date.now() ? kv.get(k)!.v : null), set: async (k, v, _m, ms) => void kv.set(k, { v, exp: Date.now() + ms }) };
    const first = gemini(new RedisExhaustionStore(redis), { flash: [daily] });
    await first.t.complete(req).catch(() => undefined);
    // "restart": a fresh transport and store over the same Redis
    const store2 = new RedisExhaustionStore(redis);
    const second = gemini(store2, {});
    const chain = new ChainTransport([{ model: "flash", transport: second.t }, { model: "flash-lite", transport: second.t }], store2);
    expect((await chain.complete(req)).model).toBe("flash-lite");
    expect(second.calls).toEqual(["flash-lite"]);
  });

  it("the Claude judge cap pauses: everything out -> QuotaExceededError('waiting for judge quota') with the earliest reset", async () => {
    const store = new MemoryExhaustionStore();
    const g = gemini(store, { flash: [daily], "flash-lite": [daily] });
    const paid: string[] = [];
    const chain = new ChainTransport([{ model: "flash", transport: g.t }, { model: "flash-lite", transport: g.t }, { model: "claude-sonnet-5-5", transport: claude(paid), capUsd: 3, spentUsd: () => 3.01 }], store);
    const err = (await chain.complete(req).catch((e: unknown) => e)) as QuotaExceededError;
    expect(err).toBeInstanceOf(QuotaExceededError);
    expect(err.message).toMatch(/waiting for judge quota/);
    expect(Math.abs(Date.now() + err.retryAfterMs! - nextPacificMidnight())).toBeLessThan(5_000);
    expect(paid).toEqual([]); // the cap is checked before calling
  });

  it("Claude erroring twice in a row is treated as out (then the job pauses)", async () => {
    const store = new MemoryExhaustionStore();
    const g = gemini(store, { flash: [daily], "flash-lite": [daily] });
    const paid: string[] = [];
    const chain = new ChainTransport([{ model: "flash", transport: g.t }, { model: "flash-lite", transport: g.t }, { model: "claude-sonnet-5-5", transport: claude(paid, 2), capUsd: 3, spentUsd: () => 0 }], store);
    await expect(chain.complete(req)).rejects.toThrow(/claude 500/); // 1st error: thrown (the job retries)
    await expect(chain.complete(req)).rejects.toThrow(/waiting for judge quota/); // 2nd: out -> pause
    expect(await store.until("claude-sonnet-5-5")).not.toBeNull();
  });

  it("a pinned judge model (golden runs) starts the chain there instead of stopping there", async () => {
    const store = new MemoryExhaustionStore();
    const g = gemini(store, { flash: [daily] });
    const chain = new ChainTransport([{ model: "flash", transport: g.t }, { model: "flash-lite", transport: g.t }], store);
    expect((await chain.complete({ ...req, model: "flash" })).model).toBe("flash-lite");
  });

  it("daily vs per-minute 429s, and the reset is computed for Pacific time", () => {
    expect(is429Daily("quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier")).toBe(true);
    expect(is429Daily("limit: 0, model: gemini-x")).toBe(true);
    expect(is429Daily("quotaId: GenerateRequestsPerMinutePerProjectPerModel-FreeTier")).toBe(false);
    // 2026-11-22 05:00 UTC = 2026-11-21 21:00 PST -> next midnight PST = 2026-11-22 08:00 UTC
    expect(new Date(nextPacificMidnight(Date.UTC(2026, 10, 22, 5))).toISOString()).toBe("2026-11-22T08:00:00.000Z");
    // summer (PDT): 2026-07-01 12:00 UTC = 05:00 PDT -> 2026-07-02 07:00 UTC
    expect(new Date(nextPacificMidnight(Date.UTC(2026, 6, 1, 12))).toISOString()).toBe("2026-07-02T07:00:00.000Z");
  });
});
