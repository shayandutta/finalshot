import { genAIClientOptions } from "./gemini";
import { appendVertexSpend } from "./vertexSpend";

/**
 * Memory M2 (docs/ENTERPRISE_PLAN.md §7): text embeddings of shot recipes on Vertex (no Modal). Model
 * gemini-embedding-001; price $0.15 per 1M input tokens (Vertex list price, UNVERIFIED against the rate card), tokens
 * estimated as chars/4 when the reply carries no count. Every call writes one ledger line.
 */
export const EMBED_MODEL = "gemini-embedding-001";
export const EMBED_DIMS = 768;
const EMBED_USD_PER_M = 0.15;

export type EmbedFn = (args: { model: string; contents: string[]; config: { outputDimensionality: number; taskType: string } }) => Promise<{ embeddings?: { values?: number[] }[] }>;

export function embedCostUsd(texts: readonly string[]): number {
  const tokens = texts.reduce((n, t) => n + Math.ceil(t.length / 4), 0);
  return (tokens * EMBED_USD_PER_M) / 1e6;
}

export async function createEmbedApi(v: { project: string; location: string; apiKey?: string; keyFile?: string }): Promise<EmbedFn> {
  const { GoogleGenAI } = await import("@google/genai");
  const ai = new GoogleGenAI(genAIClientOptions({ apiKey: "", vertex: v }));
  return (args) => ai.models.embedContent(args) as ReturnType<EmbedFn>;
}

/** Embeds in batches (the API takes up to 250 texts per call; we send 100). Unit-normalised vectors. */
export async function embedTexts(api: EmbedFn, texts: readonly string[], opts: { ledger?: string; purpose?: string; taskType?: string } = {}): Promise<number[][]> {
  // Vertex rejects the whole batch on one empty text ("The text content is empty"): refuse before paying
  const empty = texts.findIndex((t) => !t.trim());
  if (empty >= 0) throw new Error(`embedTexts: text ${empty} is empty`);
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += 100) {
    const batch = texts.slice(i, i + 100);
    const r = await api({ model: EMBED_MODEL, contents: [...batch], config: { outputDimensionality: EMBED_DIMS, taskType: opts.taskType ?? "SEMANTIC_SIMILARITY" } });
    const vecs = (r.embeddings ?? []).map((e) => normalise(e.values ?? []));
    if (vecs.length !== batch.length || vecs.some((x) => x.length === 0)) throw new Error(`embedding reply had ${vecs.length} vectors for ${batch.length} texts`);
    if (opts.ledger) {
      const tokens = batch.reduce((n, t) => n + Math.ceil(t.length / 4), 0);
      appendVertexSpend(opts.ledger, { purpose: opts.purpose ?? "memory_embed", model: EMBED_MODEL, inputTokens: tokens, outputTokens: 0, costUsd: embedCostUsd(batch) });
    }
    out.push(...vecs);
  }
  return out;
}

export function normalise(v: readonly number[]): number[] {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return n > 0 ? v.map((x) => x / n) : [...v];
}
