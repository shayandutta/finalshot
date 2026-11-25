import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { embedCostUsd, embedTexts, normalise, type EmbedFn } from "./embed";

describe("embedTexts", () => {
  it("batches by 100, normalises, writes one ledger line per call", async () => {
    const calls: number[] = [];
    const api: EmbedFn = async ({ contents }) => { calls.push(contents.length); return { embeddings: contents.map(() => ({ values: [3, 4] })) }; };
    const ledger = join(mkdtempSync(join(tmpdir(), "emb-")), "l.jsonl");
    const v = await embedTexts(api, Array.from({ length: 150 }, (_, i) => `text ${i}`), { ledger });
    expect(calls).toEqual([100, 50]);
    expect(v[0]).toEqual([0.6, 0.8]);
    expect(readFileSync(ledger, "utf8").trim().split("\n")).toHaveLength(2);
  });
  it("a short reply is an error, not silent zeros", async () => {
    await expect(embedTexts(async () => ({ embeddings: [] }), ["a"])).rejects.toThrow(/0 vectors for 1/);
  });
  it("prices by chars/4 tokens", () => {
    expect(embedCostUsd(["x".repeat(4000)])).toBeCloseTo((1000 * 0.15) / 1e6, 9);
    expect(normalise([0, 0])).toEqual([0, 0]);
  });
});

describe("embedTexts guards", () => {
  it("refuses an empty text before any call (Vertex 400 'The text content is empty')", async () => {
    const api = vi.fn();
    await expect(embedTexts(api as never, ["close shot", "  "])).rejects.toThrow(/text 1 is empty/);
    expect(api).not.toHaveBeenCalled();
  });
});

describe("judge thinking (cost)", () => {
  it("E2 product reads run with minimal thinking, like the other judges", async () => {
    const { isJudgePurpose } = await import("./gemini");
    expect(isJudgePurpose("product_check")).toBe(true);
    expect(isJudgePurpose("text_read")).toBe(true); // ads gap #8: the in-picture text read-back
    expect(isJudgePurpose("shotlist")).toBe(false);
  });
});
