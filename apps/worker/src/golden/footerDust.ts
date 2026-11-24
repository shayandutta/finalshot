/**
 * The /launch footer clip: Desert Sunset shot 1 (the rider and his camel on the dune at sunset) turns to dust while
 * the camera pulls back and pans. One Veo 3.1 (full, 720p, 8 s, no audio) image-to-video take, $1.60 by VEO_PRICES.
 * Every paid call goes through VeoClient's budget (VERTEX_MAX_USD) and the spend ledger.
 *   FRAME=<png> OUT=<mp4> pnpm --filter @frameloop/worker exec tsx src/golden/footerDust.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { loadEnv } from "@frameloop/db";
import { appendVeoSpend, createVeoApi, ledgerPath, vertexCap, vertexSpentUsd, VeoClient, veoVertexFromEnv } from "@frameloop/llm";

export const FOOTER_DUST_PROMPT =
  "The rider in his red turban and his camel stand still on the dune crest at sunset. A gust of wind rises and they " +
  "begin to crumble into fine sand-coloured dust, starting at the camel's head and sweeping back over the rider, the " +
  "grains carried off to the right on the wind until only their footprints remain on the empty dune. As they turn to " +
  "dust the camera slowly pulls back and pans to the right from a short distance, showing more of the dunes and the " +
  "low sun. Photoreal, warm sunset light, natural film grain, one continuous take.";
export const FOOTER_DUST_NEGATIVE = "cartoon, CGI look, text, watermark, extra people, extra animals, cut, flicker";

async function main() {
  loadEnv();
  const frame = process.env.FRAME, out = process.env.OUT;
  if (!frame || !out) throw new Error("FRAME and OUT are required");
  const v = veoVertexFromEnv();
  if (!v) throw new Error("GEMINI_BACKEND is not vertex");
  const ledger = process.env.LEDGER ?? ledgerPath();
  const client = new VeoClient({
    api: () => createVeoApi(v),
    budget: { capUsd: vertexCap(), spentUsd: () => vertexSpentUsd(ledger), onSpend: (s) => appendVeoSpend(ledger, { item: `launch footer dust ${s.item}`, costUsd: s.costUsd }) },
    redact: [v.apiKey ?? ""],
  });
  console.log(`spent before: $${vertexSpentUsd(ledger).toFixed(2)} of cap $${vertexCap()}`);
  const name = await client.submit({ image: readFileSync(frame), mimeType: "image/png", prompt: FOOTER_DUST_PROMPT, negativePrompt: FOOTER_DUST_NEGATIVE, durationSec: 8, aspectRatio: "16:9", tier: "full" });
  const t0 = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, 10_000));
    const p = await client.poll(name, 8, "full", "footer");
    if (p.state === "running") { console.log(`running ${Math.round((Date.now() - t0) / 1000)} s`); continue; }
    if (p.state === "failed") throw new Error(`veo failed: ${p.error}`);
    writeFileSync(out, p.video);
    console.log(`saved ${out} (${p.video.length} bytes), $${p.costUsd.toFixed(2)}; spent after: $${vertexSpentUsd(ledger).toFixed(2)}`);
    return;
  }
}

if (process.argv[1]?.endsWith("footerDust.ts")) main().catch((e) => { console.error((e as Error).message); process.exit(1); });
