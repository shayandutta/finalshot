import { describe, expect, it } from "vitest";
import { GeminiImageClient, type GenerateContentFn } from "@frameloop/llm";
import { PermanentError } from "@frameloop/providers";
import { geminiAspect, GeminiImageAdapter, geminiImageAdapterFromEnv, geminiImageRoute } from "./geminiImageAdapter";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const reply = { candidates: [{ content: { parts: [{ inlineData: { data: PNG.toString("base64"), mimeType: "image/png" } }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 1120 } };
const input = { nodeType: "shot_keyframe" as const, prompt: "p", seed: 1, width: 1920, height: 1080, refImages: [Buffer.from("r")], params: {} };

function adapter(api: GenerateContentFn, fallback?: string) {
  const lines: { item: string; costUsd: number }[] = [];
  const client = new GeminiImageClient({ api, budget: { capUsd: 30, spentUsd: () => 0, onSpend: (s) => lines.push(s) } });
  return { a: new GeminiImageAdapter(client, "gemini-3-pro-image", fallback), lines };
}

describe("Gemini image adapter", () => {
  it("makes the image on submit; getStatus hands over the file and the cost", async () => {
    const { a, lines } = adapter(async () => reply);
    const { providerJobId } = await a.submit(input);
    expect(providerJobId).toMatch(/^gimg:gemini-3-pro-image:/);
    const st = await a.getStatus(providerJobId);
    expect(st.state).toBe("succeeded");
    expect(st.costUsd).toBeGreaterThan(0.1);
    expect(lines).toHaveLength(1);
  });
  it("a 429 on Pro goes to the fallback once", async () => {
    const models: string[] = [];
    const { a } = adapter(async (args) => { models.push(args.model); if (args.model === "gemini-3-pro-image") throw Object.assign(new Error("RESOURCE_EXHAUSTED"), { status: 429 }); return reply; }, "gemini-3.1-flash-image");
    const { providerJobId } = await a.submit(input);
    expect(models).toEqual(["gemini-3-pro-image", "gemini-3.1-flash-image"]);
    expect(providerJobId).toMatch(/^gimg:gemini-3.1-flash-image:/);
  });
  it("a blocked image is a permanent failure (no fallback)", async () => {
    const { a } = adapter(async () => ({ promptFeedback: { blockReason: "SAFETY" } }), "gemini-3.1-flash-image");
    await expect(a.submit(input)).rejects.toBeInstanceOf(PermanentError);
  });
  it("aspect, env and route", () => {
    expect(geminiAspect(1920, 1080)).toBe("16:9");
    expect(geminiAspect(1080, 1920)).toBe("9:16");
    expect(geminiAspect(1440, 1080)).toBe("4:3");
    expect(geminiImageAdapterFromEnv({ KEYFRAME_ENGINE: "kleinbase4b", GEMINI_BACKEND: "vertex" })).toBeUndefined();
    expect(geminiImageAdapterFromEnv({ KEYFRAME_ENGINE: "gemini" })).toBeUndefined(); // needs Vertex
    expect(geminiImageAdapterFromEnv({ KEYFRAME_ENGINE: "gemini", GEMINI_BACKEND: "vertex", GOOGLE_CLOUD_PROJECT: "p" })?.model).toBe("gemini-3-pro-image");
    const node = (type: string) => ({ node: { type, modelId: "modal:flux2-klein-4b" } });
    expect(geminiImageRoute(node("shot_keyframe"), true)).toBe(true);
    expect(geminiImageRoute(node("character_sheet"), true)).toBe(true);
    expect(geminiImageRoute(node("shot_video"), true)).toBe(false);
    expect(geminiImageRoute(node("shot_keyframe"), false)).toBe(false);
    expect(geminiImageRoute({ ...node("shot_keyframe"), providerJobId: "fc-123" }, true)).toBe(false); // already on klein
  });
});
