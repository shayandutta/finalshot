import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { QuotaExceededError } from "./types";

/**
 * Gemini on Vertex is paid (Shayan 2026-11-22: a ₹3,000 prepaid balance; the $300 trial does not cover Gemini).
 * Every call goes in the spend ledger, and a hard cap (VERTEX_MAX_USD, default $30) pauses jobs.
 *
 * $ per 1M tokens. Source: third-party listings of Vertex prices (Maxim, pi.dev; 2026-11-22), the official page
 * had no 3.5 row in what we could read: CHECK on cloud.google.com/vertex-ai/generative-ai/pricing. Unknown models
 * are priced as flash (the dearest we use), so the cap errs on the safe side.
 */
export const VERTEX_PRICES: Record<string, { inPerM: number; outPerM: number }> = {
  "gemini-3.5-flash": { inPerM: 1.5, outPerM: 9.0 },
  "gemini-3.5-flash-lite": { inPerM: 1.5, outPerM: 9.0 }, // NOT CHECKED: priced as flash until confirmed
};

export function vertexCostUsd(model: string, inputTokens: number, outputTokens: number): number {
  const p = VERTEX_PRICES[model] ?? VERTEX_PRICES["gemini-3.5-flash"]!;
  return (inputTokens * p.inPerM + outputTokens * p.outPerM) / 1e6;
}

/** Vertex is paused (cap reached or a billing error): jobs wait (like a quota wait) and nothing falls over to another paid model. */
export class VertexPausedError extends QuotaExceededError {
  constructor(readonly reason: "cap" | "billing", detail: string) {
    super(`Vertex paused (${reason === "cap" ? "spend cap reached" : "billing error"}): ${detail}. Tell Shayan; jobs wait until he resumes it.`, 30 * 60_000);
    this.name = "VertexPausedError";
  }
}

export function isVertexBillingError(status: number, message: string): boolean {
  return /BILLING_DISABLED|billing account|billing is (not )?(enabled|disabled)|billing to be enabled|prepaid|insufficient (funds|balance)/i.test(message) || (status === 403 && /billing/i.test(message));
}

/** Total Vertex $ so far: the sum of the ledger's "vertex" lines (all days: the cap covers the whole prepaid balance). */
export function vertexSpentUsd(file: string): number {
  if (!existsSync(file)) return 0;
  let sum = 0;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.includes('"app":"vertex"')) continue;
    try { sum += Number(JSON.parse(line).jobUsd ?? 0); } catch { /* a torn line: skip */ }
  }
  return sum;
}

export function appendVertexSpend(file: string, s: { purpose: string; model: string; inputTokens: number; outputTokens: number; costUsd: number }): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify({
    time: new Date().toISOString(), app: "vertex", item: `${s.purpose} (${s.model}, ${s.inputTokens} in / ${s.outputTokens} out tokens)`,
    guardUsd: null, jobUsd: Math.round(s.costUsd * 1e6) / 1e6, source: "tokens from the Vertex reply x VERTEX_PRICES (packages/llm/src/vertexSpend.ts)",
  }) + "\n");
}

/** A Veo clip (Part 6 premium hero): one "vertex" ledger line, counted in the same VERTEX_MAX_USD cap. */
export function appendVeoSpend(file: string, s: { item: string; costUsd: number }): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify({
    time: new Date().toISOString(), app: "vertex", item: s.item, guardUsd: null, jobUsd: Math.round(s.costUsd * 1e6) / 1e6,
    source: "seconds requested x VEO_PRICES (packages/llm/src/veo.ts; cloud.google.com/vertex-ai/generative-ai/pricing, read 2026-11-23)",
  }) + "\n");
}
