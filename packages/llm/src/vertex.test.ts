import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GeminiTransport, genAIClientOptions, vertexFromEnv } from "./gemini";
import { ChainTransport, MemoryExhaustionStore } from "./quota";
import { scopeStore } from "./factory";
import { isVertexBillingError, vertexCostUsd, vertexSpentUsd, VertexPausedError } from "./vertexSpend";

describe("Gemini on Vertex AI behind GEMINI_BACKEND=vertex (Shayan 2026-11-22; not switched on yet)", () => {
  it("unset or anything else -> AI Studio, unchanged", () => {
    expect(vertexFromEnv({})).toBeUndefined();
    expect(vertexFromEnv({ GEMINI_BACKEND: "studio", GOOGLE_CLOUD_PROJECT: "p" })).toBeUndefined();
    expect(genAIClientOptions({ apiKey: "k" })).toEqual({ apiKey: "k" });
  });
  it("vertex -> project + location (default global), credentials from ADC or a Vertex API key", () => {
    expect(vertexFromEnv({ GEMINI_BACKEND: "vertex", GOOGLE_CLOUD_PROJECT: "farsight-trial" }, () => false)).toEqual({ project: "farsight-trial", location: "global" });
    const v = vertexFromEnv({ GEMINI_BACKEND: "Vertex", GOOGLE_CLOUD_PROJECT: "p", GOOGLE_CLOUD_LOCATION: "us-central1", VERTEX_API_KEY: "vk" }, () => false)!;
    expect(genAIClientOptions({ apiKey: "", vertex: v })).toEqual({ vertexai: true, project: "p", location: "us-central1", apiKey: "vk" });
  });
  it("vertex needs no AI Studio key, but needs a project", () => {
    expect(() => new GeminiTransport({ apiKey: "", textModel: "t", visionModel: "v", vertex: { project: "p", location: "global" } })).not.toThrow();
    expect(() => new GeminiTransport({ apiKey: "", textModel: "t", visionModel: "v", vertex: { project: "", location: "global" } })).toThrow(/GOOGLE_CLOUD_PROJECT/);
    expect(() => new GeminiTransport({ apiKey: "", textModel: "t", visionModel: "v" })).toThrow(/GEMINI_API_KEY/);
  });
});

describe("Vertex is paid (Shayan 2026-11-22): key file, ledger, $30 cap, billing error = pause", () => {
  const usage = { promptTokenCount: 1000, candidatesTokenCount: 100, thoughtsTokenCount: 50 };
  const ok = async () => ({ text: "{}", usageMetadata: usage });
  it("the service-account key: GOOGLE_APPLICATION_CREDENTIALS, else ~/.config/farsight/vertex.json when it exists", () => {
    const v = vertexFromEnv({ GEMINI_BACKEND: "vertex", GOOGLE_CLOUD_PROJECT: "p", HOME: "/h" }, (f) => f === join("/h", ".config", "farsight", "vertex.json"))!;
    expect(v.keyFile).toBe(join("/h", ".config", "farsight", "vertex.json"));
    expect(genAIClientOptions({ apiKey: "", vertex: v })).toMatchObject({ vertexai: true, googleAuthOptions: { keyFilename: join("/h", ".config", "farsight", "vertex.json") } });
    expect(vertexFromEnv({ GEMINI_BACKEND: "vertex", GOOGLE_CLOUD_PROJECT: "p", HOME: "/h", GOOGLE_APPLICATION_CREDENTIALS: "/k.json" }, () => true)!.keyFile).toBe("/k.json");
  });
  it("every call is reported with its tokens and $ (thinking tokens billed as output)", async () => {
    const spent: unknown[] = [];
    const t = new GeminiTransport({ apiKey: "", textModel: "gemini-3.5-flash", visionModel: "gemini-3.5-flash", vertex: { project: "p", location: "global" }, generateContent: ok,
      vertexBudget: { capUsd: 30, spentUsd: () => 0, onSpend: (s) => spent.push(s) } });
    await t.complete({ purpose: "shotlist", prompt: "x" });
    expect(spent).toEqual([{ purpose: "shotlist", model: "gemini-3.5-flash", inputTokens: 1000, outputTokens: 150, costUsd: vertexCostUsd("gemini-3.5-flash", 1000, 150) }]);
    expect(vertexCostUsd("gemini-3.5-flash", 1e6, 0)).toBe(1.5);
  });
  it("at the cap: no call, the job waits (a quota-type pause) and the chain does not hand over to another model", async () => {
    let calls = 0;
    const t = new GeminiTransport({ apiKey: "", textModel: "f", visionModel: "f", vertex: { project: "p", location: "global" }, generateContent: async () => { calls++; return ok(); },
      vertexBudget: { capUsd: 30, spentUsd: () => 30.01, onSpend: () => undefined } });
    const other = { complete: async () => { calls += 100; return { text: "{}", inputTokens: 0, outputTokens: 0, model: "lite" }; } };
    const chain = new ChainTransport([{ model: "f", transport: t }, { model: "lite", transport: other }], new MemoryExhaustionStore());
    await expect(chain.complete({ purpose: "continuity", prompt: "x" })).rejects.toBeInstanceOf(VertexPausedError);
    expect(calls).toBe(0);
  });
  it("a billing error pauses (no retries), and the message says so", async () => {
    let calls = 0;
    const t = new GeminiTransport({ apiKey: "", textModel: "f", visionModel: "f", vertex: { project: "p", location: "global" }, sleep: async () => undefined,
      generateContent: async () => { calls++; throw Object.assign(new Error('{"error":{"code":403,"status":"PERMISSION_DENIED","message":"This API method requires billing to be enabled."}}'), { status: 403 }); },
      vertexBudget: { capUsd: 30, spentUsd: () => 0, onSpend: () => undefined } });
    await expect(t.complete({ purpose: "shotlist", prompt: "x" })).rejects.toThrow(/Vertex paused \(billing error\)/);
    expect(calls).toBe(1);
    expect(isVertexBillingError(429, "RESOURCE_EXHAUSTED")).toBe(false);
  });
  it("the spend so far = the ledger's vertex lines", () => {
    const f = join(mkdtempSync(join(tmpdir(), "vx-")), "ledger.jsonl");
    writeFileSync(f, [JSON.stringify({ app: "vertex", jobUsd: 0.25 }), JSON.stringify({ app: "anthropic", jobUsd: 9 }), JSON.stringify({ app: "vertex", jobUsd: 0.5 }), "{torn"].join("\n"));
    expect(vertexSpentUsd(f)).toBeCloseTo(0.75);
  });
});

describe("quota marks are per backend", () => {
  it("an AI Studio mark on flash does not block flash on Vertex", async () => {
    const base = new MemoryExhaustionStore();
    await base.mark("gemini-3.5-flash", Date.now() + 3_600_000, "daily quota");
    expect(await scopeStore(base, "vertex:").until("gemini-3.5-flash")).toBeNull();
    expect(await scopeStore(base, "").until("gemini-3.5-flash")).not.toBeNull();
  });
});
