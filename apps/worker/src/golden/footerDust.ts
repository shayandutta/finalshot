/**
 * The /launch footer clip: Desert Sunset shot 1 (the rider and his camel on the dune at sunset) turns to dust while
 * the camera pulls back and pans. One Veo 3.1 (full, 720p, 8 s, no audio) image-to-video take, $1.60 by VEO_PRICES.
 * Every paid call goes through VeoClient's budget (VERTEX_MAX_USD) and the spend ledger.
 *   FRAME=<png> OUT=<mp4> [LAST=<png>] pnpm --filter @frameloop/worker exec tsx src/golden/footerDust.ts
 *
 * Take B (2026-11-24, $1.60) was REJECTED by the approver: the camel's head burst, the figures came back once the
 * sand cleared, then sank into the dune. Root cause: the prompt named a starting point ("starting at the camel's
 * head", read as an explosion) and nothing pinned the end state, so Veo invented one. Fix for any next take (needs a
 * yes): LAST = the empty-dune plate as Veo 3.1's last frame (the clip must end with nobody there), a locked-off camera
 * (a move fights the last frame), and wording that says the dust peels off gradually from the edges, nothing bursts,
 * nothing sinks or reappears.
 *
 * Take C (2026-11-24, $1.60, with that fix) was also REJECTED: a second rider appeared mid-clip. Two failures for the
 * same effect: generation for this clip is STOPPED (approver, 2026-11-24). The footer uses take B trimmed to start at
 * 3.0 s (after the head burst).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { loadEnv } from "@frameloop/db";
import { appendVeoSpend, createVeoApi, ledgerPath, vertexCap, vertexSpentUsd, VeoClient, veoVertexFromEnv } from "@frameloop/llm";

export const FOOTER_DUST_PROMPT_B_REJECTED =
  "The rider in his red turban and his camel stand still on the dune crest at sunset. A gust of wind rises and they " +
  "begin to crumble into fine sand-coloured dust, starting at the camel's head and sweeping back over the rider, the " +
  "grains carried off to the right on the wind until only their footprints remain on the empty dune. As they turn to " +
  "dust the camera slowly pulls back and pans to the right from a short distance, showing more of the dunes and the " +
  "low sun. Photoreal, warm sunset light, natural film grain, one continuous take.";
export const FOOTER_DUST_PROMPT =
  "Locked-off camera. The rider in his red turban sits on his camel on the dune crest at sunset, perfectly still. " +
  "Slowly, grain by grain, both of them turn into fine sand-coloured dust that peels away from their edges and drifts " +
  "off to the right on a light wind, like sand blown off a sculpture, until nothing of them is left and the dune is " +
  "empty except for their footprints. Nothing bursts or explodes, they do not move, sink or reappear. Photoreal, warm " +
  "sunset light, natural film grain, one continuous take.";
export const FOOTER_DUST_NEGATIVE = "cartoon, CGI look, explosion, burst, sinking, walking, reappearing, camera movement, text, watermark, extra people, extra animals, cut, flicker";

async function main() {
  loadEnv();
  const frame = process.env.FRAME, out = process.env.OUT, last = process.env.LAST;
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
  const name = await client.submit({ image: readFileSync(frame), mimeType: "image/png", ...(last ? { lastFrame: readFileSync(last) } : {}), prompt: FOOTER_DUST_PROMPT, negativePrompt: FOOTER_DUST_NEGATIVE, durationSec: 8, aspectRatio: "16:9", tier: "full" });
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
