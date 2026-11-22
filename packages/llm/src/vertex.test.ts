import { describe, expect, it } from "vitest";
import { GeminiTransport, genAIClientOptions, vertexFromEnv } from "./gemini";

describe("Gemini on Vertex AI behind GEMINI_BACKEND=vertex (Shayan 2026-11-22; not switched on yet)", () => {
  it("unset or anything else -> AI Studio, unchanged", () => {
    expect(vertexFromEnv({})).toBeUndefined();
    expect(vertexFromEnv({ GEMINI_BACKEND: "studio", GOOGLE_CLOUD_PROJECT: "p" })).toBeUndefined();
    expect(genAIClientOptions({ apiKey: "k" })).toEqual({ apiKey: "k" });
  });
  it("vertex -> project + location (default global), credentials from ADC or a Vertex API key", () => {
    expect(vertexFromEnv({ GEMINI_BACKEND: "vertex", GOOGLE_CLOUD_PROJECT: "farsight-trial" })).toEqual({ project: "farsight-trial", location: "global" });
    const v = vertexFromEnv({ GEMINI_BACKEND: "Vertex", GOOGLE_CLOUD_PROJECT: "p", GOOGLE_CLOUD_LOCATION: "us-central1", VERTEX_API_KEY: "vk" })!;
    expect(genAIClientOptions({ apiKey: "", vertex: v })).toEqual({ vertexai: true, project: "p", location: "us-central1", apiKey: "vk" });
  });
  it("vertex needs no AI Studio key, but needs a project", () => {
    expect(() => new GeminiTransport({ apiKey: "", textModel: "t", visionModel: "v", vertex: { project: "p", location: "global" } })).not.toThrow();
    expect(() => new GeminiTransport({ apiKey: "", textModel: "t", visionModel: "v", vertex: { project: "", location: "global" } })).toThrow(/GOOGLE_CLOUD_PROJECT/);
    expect(() => new GeminiTransport({ apiKey: "", textModel: "t", visionModel: "v" })).toThrow(/GEMINI_API_KEY/);
  });
});
