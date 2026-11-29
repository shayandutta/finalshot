import { describe, expect, it } from "vitest";
import { assertLiveCallAllowed, GeminiTransport } from "./gemini";
import { ClaudeTransport } from "./claude";

describe("no real LLM call from a test run without LIVE_TESTS=1", () => {
  it("blocks under vitest, allows with LIVE_TESTS=1 or outside vitest", () => {
    expect(() => assertLiveCallAllowed("gemini", { VITEST: "true" })).toThrow(/blocked under vitest/);
    expect(() => assertLiveCallAllowed("gemini", { VITEST: "true", LIVE_TESTS: "1" })).not.toThrow();
    expect(() => assertLiveCallAllowed("gemini", {})).not.toThrow();
  });

  it("a real Gemini (Vertex) transport refuses before any network call", async () => {
    const prev = process.env.LIVE_TESTS; delete process.env.LIVE_TESTS;
    const t = new GeminiTransport({ apiKey: "", textModel: "m", visionModel: "m", vertex: { project: "p", location: "l" } });
    await expect(t.complete({ purpose: "continuity", prompt: "x" } as never)).rejects.toThrow(/blocked under vitest/);
    if (prev !== undefined) process.env.LIVE_TESTS = prev;
  });

  it("a real Claude transport refuses before any network call", async () => {
    const prev = process.env.LIVE_TESTS; delete process.env.LIVE_TESTS;
    const t = new ClaudeTransport({ apiKey: "sk-test-not-real", model: "m" } as never);
    await expect(t.complete({ purpose: "continuity", prompt: "x" } as never)).rejects.toThrow(/blocked under vitest/);
    if (prev !== undefined) process.env.LIVE_TESTS = prev;
  });
});
