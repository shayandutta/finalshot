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
