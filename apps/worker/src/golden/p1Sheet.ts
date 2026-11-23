/**
 * Pipeline parity P1 test (docs/PIPELINE_PARITY_PLAN.md; Shayan 2026-11-23 "do whatever is required ... lets do it").
 * Per Gemini image engine: one front portrait of the SPRING woman, then SPRING sh1 / sh3 / sh4 with the portrait as
 * "Image 1" and a short prompt (shortKeyframePrompt). Vertex only (no Modal). Cap: P1_CAP_USD (default $1.30).
 * Writes out/parity/P1/<engine>/{portrait,sh1,sh3,sh4}.png + prompts.json; every call lands in the spend ledger.
 *   pnpm --filter @frameloop/worker exec tsx src/golden/p1Sheet.ts [engine ...]
 */
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadEnv } from "@frameloop/db";
import { appendGeminiImageSpend, createGeminiImageApi, GeminiImageClient, ledgerPath, vertexCap, vertexFromEnv, vertexSpentUsd } from "@frameloop/llm";
import { shortKeyframePrompt, type ShortShot } from "@frameloop/shared";

const ENGINES = ["gemini-2.5-flash-image", "gemini-3.1-flash-image", "gemini-3-pro-image"];

const WOMAN = "a woman in her mid-twenties with shoulder-length dark brown hair, wearing a long dark forest-green wool coat, dark trousers and brown leather boots";
const REF = "the woman: keep her face, hair, coat and boots exactly as in this image";

const PORTRAIT: ShortShot = {
  framing: "Full-body portrait, front view, standing still, plain light grey studio backdrop",
  lensMm: 50,
  who: WOMAN.replace(/^a /, "A "),
  action: "looks calmly toward the camera",
  place: "Even soft studio light, nothing else in the frame",
};

// SPRING FOLLOWS HER (Shayan's script, 23 Nov), shots 1, 3, 4: his scene text, shortened to the first instant
const SHOTS: Record<string, ShortShot> = {
  sh1: {
    framing: "Medium tracking shot beside her, seen in profile moving left to right, camera at waist height",
    lensMm: 50,
    who: "The woman",
    action: "walks briskly through deep snow, her breath visible in the cold air; behind her, each footprint is filled with dark earth, moss and tiny white flowers, a trail of green only where she has stepped",
    place: "A silent snow-covered birch forest in early morning, near trunks blurred in the foreground, far trees soft",
    light: "Cold pale morning light through the trees",
  },
  sh3: {
    framing: "Wide shot, the woman small in the centre",
    lensMm: 24,
    who: "The woman",
    action: "stands in the middle of a round snowy clearing with her face lifted to the trees; a ring of fresh green grass spreads outward across the snow from her feet, and the bare birch branches around the clearing are bursting into pale pink blossom, petals lifting into shafts of sunlight",
    place: "A snowy forest clearing ringed by white birch trees, late morning",
    light: "Low sun breaking through, light shafts in the cold air",
  },
  sh4: {
    framing: "Close-up, three-quarter view of her face",
    lensMm: 85,
    focus: "shallow depth of field",
    who: "The woman",
    action: "looks up at blossoming branches with a quiet, curious smile; falling snowflakes turn into pink petals as they drift past her face, one petal soft and out of focus close to the lens",
    place: "Background: out-of-focus birch trunks and pink blossom",
    light: "Soft late-morning daylight on her face",
  },
};

async function main() {
  loadEnv();
  const v = vertexFromEnv();
  if (!v) throw new Error("GEMINI_BACKEND is not vertex");
  const ledger = ledgerPath();
  const cap = Number(process.env.P1_CAP_USD ?? 1.3);
  const start = vertexSpentUsd(ledger);
  const engines = process.argv.slice(2).length ? process.argv.slice(2) : ENGINES;
  const root = join(dirname(ledger), "..", "parity", "P1");
  // run cap (this test) inside the global VERTEX_MAX_USD cap
  const client = new GeminiImageClient({
    factory: () => createGeminiImageApi(v),
    budget: {
      capUsd: Math.min(vertexCap(), start + cap),
      spentUsd: () => vertexSpentUsd(ledger),
      onSpend: (s) => appendGeminiImageSpend(ledger, { item: `parity P1 ${s.item}`, costUsd: s.costUsd }),
    },
  });
  console.log(`vertex spent before: $${start.toFixed(4)} | run cap $${cap} | global cap $${vertexCap()}`);
  for (const model of engines) {
    const dir = join(root, model);
    mkdirSync(dir, { recursive: true });
    const prompts: Record<string, string> = {};
    let portrait: Buffer | undefined = existsSync(join(dir, "portrait.png")) ? readFileSync(join(dir, "portrait.png")) : undefined;
    try {
      if (!portrait) {
        const p = shortKeyframePrompt(PORTRAIT);
        prompts.portrait = p;
        const r = await client.generate({ model, prompt: p, aspectRatio: "3:2" as const, imageSize: "2K", item: "portrait" });
        portrait = r.image;
        writeFileSync(join(dir, "portrait.png"), r.image);
        console.log(`${model} portrait $${r.costUsd.toFixed(4)} (${r.outputTokens} out tokens)`);
      }
      for (const [id, shot] of Object.entries(SHOTS)) {
        if (existsSync(join(dir, `${id}.png`))) continue;
        const p = shortKeyframePrompt({ ...shot, refs: [REF] });
        prompts[id] = p;
        const r = await client.generate({ model, prompt: p, refs: [{ bytes: portrait }], aspectRatio: "16:9", imageSize: "2K", item: id });
        writeFileSync(join(dir, `${id}.png`), r.image);
        console.log(`${model} ${id} $${r.costUsd.toFixed(4)} (${r.outputTokens} out tokens, prompt ${p.length} chars)`);
      }
    } catch (e) {
      console.error(`${model} FAILED: ${String((e as Error).message).slice(0, 300)}`);
    }
    if (Object.keys(prompts).length) writeFileSync(join(dir, "prompts.json"), JSON.stringify(prompts, null, 2));
  }
  console.log(`vertex spent this run: $${(vertexSpentUsd(ledger) - start).toFixed(4)}`);
}
main().catch((e) => { console.error(`p1 failed: ${String((e as Error).message).slice(0, 300)}`); process.exit(1); });
