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

describe("GeminiTransport: 429 / quota handling", () => {
  it("reads Google's retry hint", () => {
    expect(retryDelayMs(rateLimited(37).message)).toBe(37_000);
    expect(retryDelayMs("Please retry in 2.5s.")).toBe(2_500);
    expect(retryDelayMs("bad request")).toBeUndefined();
  });

  it("a 429 waits exactly the retry-after Google asked for, logs each failure, then succeeds", async () => {
    const { t, slept, events } = transport([rateLimited(2), rateLimited(3)]);
    const res = await t.complete(req());
    expect(res.text).toBe('{"ok":true}');
    expect(slept).toEqual([2_000, 3_000]);
    expect(events.map((e) => [e.status, e.retryInMs, e.final])).toEqual([[429, 2_000, false], [429, 3_000, false]]);
    expect(events[0]!.message).toContain("RESOURCE_EXHAUSTED"); // the full provider text is logged
  });

  it("a daily limit (wait > 60s) is not waited out: QuotaExceededError with retryAfterMs, logged as final", async () => {
    const { t, slept, events } = transport([rateLimited(3600)]);
    const err = await t.complete(req()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(QuotaExceededError);
    expect((err as QuotaExceededError).retryAfterMs).toBe(3_600_000);
    expect(slept).toEqual([]);
    expect(events).toHaveLength(1);
    expect(events[0]!.final).toBe(true);
  });

  it("429s without a hint back off exponentially, then give up with QuotaExceededError", async () => {
    const { t, slept, events } = transport([{ status: 429, message: "Too Many Requests" }, { status: 429, message: "Too Many Requests" }, { status: 429, message: "Too Many Requests" }], 2);
    await expect(t.complete(req())).rejects.toBeInstanceOf(QuotaExceededError);
    expect(slept).toHaveLength(2);
    expect(slept[1]!).toBeGreaterThan(slept[0]! * 0.9); // 1-2s, then 2-4s
    expect(events.at(-1)!.final).toBe(true);
  });

  it("a network failure (fetch failed, no status) is retried, 3 tries in all, then passed through", async () => {
    const net = { status: 0, message: "fetch failed" };
    const ok = transport([net, net]);
    await expect(ok.t.complete(req())).resolves.toMatchObject({ text: '{"ok":true}' });
    expect(ok.slept).toHaveLength(2);
    const down = transport([net, net, net, net]);
    await expect(down.t.complete(req())).rejects.toThrow("fetch failed");
    expect(down.calls).toHaveLength(3);
  });

  it("other errors are logged once and passed through, with the API key redacted", async () => {
    const { t, events } = transport([{ status: 400, message: "API key AIza-secret-key not valid" }]);
    await expect(t.complete(req())).rejects.toThrow();
    expect(events).toHaveLength(1);
    expect(events[0]!.message).toBe("API key *** not valid");
  });

  it("the judge uses the vision model; the planner keeps the text model", async () => {
    const a = transport([]);
    await a.t.complete(req("continuity"));
    await a.t.complete({ ...req("shotlist"), images: [{ mimeType: "image/png", data: Buffer.from("x") }] });
    expect(a.calls.map((c) => c.model)).toEqual(["flash", "lite"]);
  });
});

describe("GeminiTransport: judge quota fallback", () => {
  const daily = rateLimited(3600); // Google: retry in an hour = the daily quota is gone
  function judge(mode: "fallback" | "wait") {
    const calls: string[] = [];
    let clock = 1_000_000;
    let flashLeft = 1; // flash answers once, then is out of quota
    const t = new GeminiTransport({
      apiKey: "k", textModel: "lite", visionModel: "flash", judgeOnQuota: mode, judgeFallbackModel: "lite",
      now: () => clock, sleep: async () => undefined,
      generateContent: async (args) => {
        const model = (args as { model: string }).model;
        calls.push(model);
        if (model === "flash" && flashLeft-- <= 0) throw Object.assign(new Error(daily.message), { status: 429 });
        return { text: "{}", usageMetadata: {} };
      },
    });
    return { t, calls, tick: (ms: number) => (clock += ms), refill: () => (flashLeft = 99) };
  }

  it("falls back to flash-lite on the judge's daily quota, stays there until the reset, then goes back to flash", async () => {
    const j = judge("fallback");
    expect((await j.t.complete(req())).model).toBe("flash");
    expect((await j.t.complete(req())).model).toBe("lite"); // flash said "daily quota": this verdict comes from lite
    expect((await j.t.complete(req())).model).toBe("lite"); // no wasted flash call while it is blocked
    expect(j.calls).toEqual(["flash", "flash", "lite", "lite"]);
    j.tick(3_600_000 + 1); j.refill(); // quota reset
    expect((await j.t.complete(req())).model).toBe("flash");
  });

  it("'wait' mode never falls back: the quota error goes to the caller (the shot waits)", async () => {
    const j = judge("wait");
    await j.t.complete(req());
    await expect(j.t.complete(req())).rejects.toBeInstanceOf(QuotaExceededError);
    expect(j.calls).toEqual(["flash", "flash"]);
  });

  it("the planner never uses the judge model or its fallback logic", async () => {
    const j = judge("fallback");
    expect((await j.t.complete(req("shotlist"))).model).toBe("lite");
    expect(j.calls).toEqual(["lite"]);
  });
});

describe("GeminiTransport: 503 high demand", () => {
  const busy = { status: 503, message: '{"error":{"code":503,"message":"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.","status":"UNAVAILABLE"}}' };
  it("waits 30 s, 2 min, 5 min before giving up", async () => {
    const ok = transport([busy, busy]);
    expect((await ok.t.complete(req("shotlist"))).text).toBe('{"ok":true}');
    expect(ok.slept).toEqual([30_000, 120_000]);
    const fail = transport([busy, busy, busy, busy, busy]);
    await expect(fail.t.complete(req("shotlist"))).rejects.toThrow(/high demand/);
    expect(fail.slept).toEqual([30_000, 120_000, 300_000]);
    expect(fail.calls).toHaveLength(4);
  });
});
