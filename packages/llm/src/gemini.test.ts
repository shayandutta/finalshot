import { describe, expect, it } from "vitest";
import { GeminiTransport, retryDelayMs } from "./gemini";
import { QuotaExceededError, type LlmErrorEvent } from "./types";

/** A fake generateContent: throws the given errors in order, then answers. */
function fake(errors: { status: number; message: string }[]) {
  const calls: { model: string }[] = [];
  const generateContent = async (args: unknown) => {
    calls.push(args as { model: string });
    const e = errors.shift();
    if (e) throw Object.assign(new Error(e.message), { status: e.status });
    return { text: '{"ok":true}', usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3 } };
  };
  return { calls, generateContent };
}

const rateLimited = (seconds: number) => ({
  status: 429,
  message: `{"error":{"code":429,"message":"You exceeded your current quota. Please retry in ${seconds}s.","status":"RESOURCE_EXHAUSTED","details":[{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"${seconds}s"}]}}`,
});

function transport(errors: { status: number; message: string }[], maxRetries = 4) {
  const f = fake(errors);
  const slept: number[] = [];
  const events: LlmErrorEvent[] = [];
  const t = new GeminiTransport({
    apiKey: "AIza-secret-key", textModel: "lite", visionModel: "flash", maxRetries,
    generateContent: f.generateContent, sleep: async (ms) => void slept.push(ms), onError: (e) => events.push(e),
  });
  return { t, slept, events, calls: f.calls };
}

const req = (purpose = "continuity") => ({ purpose, system: "s", prompt: "p", attempt: 0 });

const daily = { status: 429, message: '{"error":{"code":429,"message":"You exceeded your current quota. Quota exceeded for metric: generate_content_free_tier_requests, limit: 20, model: gemini-3.5-flash. quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier. Please retry in 37s.","status":"RESOURCE_EXHAUSTED"}}' };
const perMinute = (s: number) => ({ status: 429, message: `{"error":{"code":429,"message":"Quota exceeded. quotaId: GenerateRequestsPerMinutePerProjectPerModel-FreeTier. Please retry in ${s}s.","status":"RESOURCE_EXHAUSTED","details":[{"retryDelay":"${s}s"}]}}` });

describe("GeminiTransport: the two kinds of 429 (2026-11-22)", () => {
  it("reads Google's retry hint", () => {
    expect(retryDelayMs(rateLimited(37).message)).toBe(37_000);
    expect(retryDelayMs("Please retry in 2.5s.")).toBe(2_500);
    expect(retryDelayMs("bad request")).toBeUndefined();
  });

  it("a DAILY 429: exactly one call, no retry, the model is marked out until midnight Pacific", async () => {
    const { MemoryExhaustionStore, ModelExhaustedError, nextPacificMidnight } = await import("./quota");
    const store = new MemoryExhaustionStore();
    const f = fake([daily]);
    const t = new GeminiTransport({ apiKey: "AIza-secret-key", textModel: "lite", visionModel: "flash", generateContent: f.generateContent, sleep: async () => undefined, store });
    const err = await t.complete(req()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelExhaustedError);
    expect(f.calls).toHaveLength(1);
    expect(Math.abs((await store.until("flash"))! - nextPacificMidnight())).toBeLessThan(5_000);
    // and the next call never reaches Google
    await t.complete(req()).catch(() => undefined);
    expect(f.calls).toHaveLength(1);
  });

  it("a PER-MINUTE 429: waits the retryDelay, retries once, then marks the model out for 60 s", async () => {
    const { MemoryExhaustionStore } = await import("./quota");
    const ok = transport([perMinute(7)]);
    expect((await ok.t.complete(req())).text).toBe('{"ok":true}');
    expect(ok.slept).toEqual([7_000]);
    const store = new MemoryExhaustionStore();
    const f = fake([perMinute(7), perMinute(7), perMinute(7)]);
    const slept: number[] = [];
    const t = new GeminiTransport({ apiKey: "k", textModel: "lite", visionModel: "flash", generateContent: f.generateContent, sleep: async (ms) => void slept.push(ms), store });
    await expect(t.complete(req())).rejects.toThrow(/per-minute/);
    expect(f.calls).toHaveLength(2); // one retry, then a switch
    const until = (await store.until("flash"))!;
    expect(until - Date.now()).toBeGreaterThan(50_000);
    expect(until - Date.now()).toBeLessThanOrEqual(60_000);
  });

  it("a 429 without a hint waits 10 s before its one retry; the key never appears in errors", async () => {
    const { t, slept, events } = transport([{ status: 429, message: "RESOURCE_EXHAUSTED AIza-secret-key" }]);
    expect((await t.complete(req())).text).toBe('{"ok":true}');
    expect(slept).toEqual([10_000]);
    expect(JSON.stringify(events)).not.toContain("AIza-secret-key");
  });
});

describe("GeminiTransport: 5xx / overloaded: at most 2 retries", () => {
  const busy = { status: 503, message: '{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}' };
  it("waits 30 s, then 2 min, then gives up (3 calls)", async () => {
    const fail = transport([busy, busy, busy, busy]);
    await expect(fail.t.complete(req("shotlist"))).rejects.toThrow(/high demand/);
    expect(fail.slept).toEqual([30_000, 120_000]);
    expect(fail.calls).toHaveLength(3);
  });
  it("quickFail (a fallback is waiting): no waiting at all", async () => {
    const fail = transport([busy]);
    await expect(fail.t.complete({ ...req("shotlist"), quickFail: true })).rejects.toThrow(/high demand/);
    expect(fail.slept).toEqual([]);
  });
});

describe("GeminiTransport: judge calls think minimally, the planner keeps its thinking (Shayan 2026-11-23)", () => {
  const run = async (purpose: string, model?: string) => {
    const f = fake([]);
    const t = new GeminiTransport({ apiKey: "k", textModel: "gemini-3.5-flash", visionModel: "gemini-3.5-flash", generateContent: f.generateContent, sleep: async () => undefined });
    await t.complete({ purpose, system: "s", prompt: "p", attempt: 0, model });
    return (f.calls[0] as unknown as { config: { thinkingConfig?: unknown } }).config.thinkingConfig;
  };
  it("continuity / face_check / reference requests carry the minimal thinking config", async () => {
    for (const p of ["continuity", "face_check", "reference"]) expect(await run(p)).toEqual({ thinkingLevel: "MINIMAL" });
    expect(await run("continuity", "gemini-2.5-flash")).toEqual({ thinkingBudget: 0 });
    expect(await run("continuity", "gemini-2.5-pro")).toEqual({ thinkingBudget: 128 });
  });
  it("planner requests carry none (model default thinking)", async () => {
    for (const p of ["shotlist", "story", "script", "concepts", "concept_judge", "fixplan", "refselect"]) expect(await run(p)).toBeUndefined();
  });
});
