import { describe, expect, it } from "vitest";
import { GeminiImageClient, geminiImageCostUsd, GeminiImageError, type GenerateContentFn } from "./geminiImage";
import { VertexPausedError } from "./vertexSpend";

const png = Buffer.from("fakepng").toString("base64");
const ok: GenerateContentFn = async () => ({ candidates: [{ content: { parts: [{ inlineData: { data: png, mimeType: "image/png" } }] } }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 1290 } });

function client(api: GenerateContentFn, spent = 0, cap = 30) {
  const lines: { item: string; costUsd: number }[] = [];
  const c = new GeminiImageClient({ api, budget: { capUsd: cap, spentUsd: () => spent, onSpend: (s) => lines.push(s) } });
  return { c, lines };
}

describe("GeminiImageClient", () => {
  it("returns the image and writes one ledger line priced from tokens", async () => {
    const { c, lines } = client(ok);
    const r = await c.generate({ model: "gemini-2.5-flash-image", prompt: "p", item: "sh1" });
    expect(r.image.toString()).toBe("fakepng");
    expect(r.costUsd).toBeCloseTo(geminiImageCostUsd("gemini-2.5-flash-image", 1000, 1290));
    expect(r.costUsd).toBeCloseTo(0.0003 + 0.0387, 4);
    expect(lines).toHaveLength(1);
  });
  it("refuses past the cap before calling", async () => {
    let called = false;
    const { c } = client(async (a) => { called = true; return ok(a); }, 29.99, 30);
    await expect(c.generate({ model: "gemini-3-pro-image", prompt: "p", item: "x" })).rejects.toBeInstanceOf(VertexPausedError);
    expect(called).toBe(false);
  });
  it("an empty reply is an error but still logs the billed tokens", async () => {
    const { c, lines } = client(async () => ({ candidates: [{ content: { parts: [{ text: "no" }] }, finishReason: "IMAGE_SAFETY" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 0 } }));
    await expect(c.generate({ model: "gemini-2.5-flash-image", prompt: "p", item: "x" })).rejects.toBeInstanceOf(GeminiImageError);
    expect(lines).toHaveLength(1);
  });
  it("unknown models are priced as the dearest row", () => {
    expect(geminiImageCostUsd("new-model", 0, 1000)).toBeGreaterThanOrEqual(geminiImageCostUsd("gemini-3-pro-image", 0, 1000));
  });
});
