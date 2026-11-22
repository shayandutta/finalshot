/**
 * Vertex smoke test (Shayan 2026-11-22): ONE flash call through the app's own transport, after "vertex active".
 * Prints the model, tokens and $ (the call also lands in out/spend/ledger.jsonl); never prints keys or the key file.
 *   pnpm --filter @frameloop/worker exec tsx src/golden/vertexSmoke.ts
 */
import { loadEnv } from "@frameloop/db";
import { createTransport, vertexFromEnv } from "@frameloop/llm";

async function main() {
  loadEnv();
  const v = vertexFromEnv();
  if (!v) throw new Error("GEMINI_BACKEND is not vertex: nothing to test");
  console.log(`backend vertex: project set ${v.project ? "yes" : "NO"}, location ${v.location}, auth ${v.apiKey ? "Vertex API key" : v.keyFile ? "service-account key file" : "ADC"}`);
  const model = process.env.GEMINI_VISION_MODEL!;
  const t = createTransport({ LLM_PROVIDER: "gemini", GEMINI_API_KEY: process.env.GEMINI_API_KEY ?? "", GEMINI_TEXT_MODEL: process.env.GEMINI_TEXT_MODEL!, GEMINI_VISION_MODEL: model });
  const res = await t.complete({ purpose: "smoke", model, system: "", attempt: 0, prompt: 'Reply with the JSON {"ok": true} and nothing else.' });
  console.log(`reply ${res.text.trim().slice(0, 40)} | ${res.model} | ${res.inputTokens} in / ${res.outputTokens} out (+ thinking tokens, billed as output: the $ incl. thinking is the ledger line it just wrote)`);
}
main().catch((e) => { console.error(`smoke failed: ${String((e as Error).message).slice(0, 300)}`); process.exit(1); });
