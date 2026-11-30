/**
 * fal bake-off: ONE keyframe + ONE action prompt on several fal video models, side by side, so the owner picks the model by
 * eye before a film spends money (2026-11-26). Paid: without --yes it only prints the estimate and exits ($0).
 * With --yes: pnpm preflight first, then each model once (no retries), every clip costed + written to the spend ledger,
 * the FAL_MAX_USD cap checked before each submit. Output: out/bakeoff/<time>/ (clips, report.json, index.html).
 *
 *   pnpm fal:bakeoff --keyframe path/to/frame.png --prompt "she spins and kicks the bag" [--seconds 5] \
 *     [--models kling26,kling3,mini,seedance] [--aspect 16:9] [--yes]
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { appendFalSpend, falSpentUsd, KlingAdapter, SeedanceAdapter, type ProviderAdapter } from "@frameloop/providers";
import { ledgerPath } from "@frameloop/llm";
import { loadEnv } from "@frameloop/db";
import { pollUntilDone, fetchOutput } from "../generation/poll";
import { probeVideo } from "../media/frames";

export const BAKEOFF_MODELS = {
  kling26: { label: "Kling 2.6 Pro (audio off)", make: (k: Auth) => new KlingAdapter("fal-ai/kling-video/v2.6/pro/image-to-video", k.auth, k.budget) },
  kling3: { label: "Kling 3 Pro (audio off)", make: (k: Auth) => new KlingAdapter("fal-ai/kling-video/v3/pro/image-to-video", k.auth, k.budget) },
  mini: { label: "Seedance 2.0 Mini 720p", make: (k: Auth) => new SeedanceAdapter("bytedance/seedance-2.0/mini/image-to-video", "720p", k.auth, k.budget) },
  seedance: { label: "Seedance 2.0 720p", make: (k: Auth) => new SeedanceAdapter("bytedance/seedance-2.0/image-to-video", "720p", k.auth, k.budget) },
} as const;
type ModelKey = keyof typeof BAKEOFF_MODELS;
interface Auth { auth: { key: string }; budget: { capUsd: number; spentUsd: () => number } }

export function parseArgs(argv: string[]) {
  const get = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
  const models = (get("models") ?? "kling26,kling3,mini,seedance").split(",").map((m) => m.trim()) as ModelKey[];
  for (const m of models) if (!(m in BAKEOFF_MODELS)) throw new Error(`unknown model "${m}" (use ${Object.keys(BAKEOFF_MODELS).join(", ")})`);
  const keyframe = get("keyframe");
  const prompt = get("prompt");
  if (!keyframe || !prompt) throw new Error("usage: --keyframe <png> --prompt \"...\" [--seconds 5] [--models ...] [--aspect 16:9] [--yes]");
  const seconds = Number(get("seconds") ?? 5);
  if (!(seconds >= 3 && seconds <= 15)) throw new Error("--seconds must be 3-15");
  const aspect = get("aspect") ?? "16:9";
  // pnpm runs this from apps/worker: a relative path is the caller's (INIT_CWD = where the command was typed)
  return { keyframe: resolve(process.env.INIT_CWD ?? process.cwd(), keyframe), prompt, seconds, models, aspect, yes: argv.includes("--yes") };
}

const sizeOf = (aspect: string) => (aspect === "9:16" ? { width: 720, height: 1280 } : aspect === "1:1" ? { width: 960, height: 960 } : { width: 1280, height: 720 });

export function inputFor(a: ReturnType<typeof parseArgs>, png: Buffer) {
  return { nodeType: "shot_video" as const, prompt: a.prompt, seed: 1, ...sizeOf(a.aspect), durationSec: a.seconds, refImages: [png], params: { durationSec: a.seconds } };
}

async function main() {
  loadEnv();
  const a = parseArgs(process.argv.slice(2));
  const png = readFileSync(a.keyframe);
  const key = process.env.FAL_KEY ?? "";
  const cap = Number(process.env.FAL_MAX_USD ?? 10);
  const ledger = ledgerPath();
  const k: Auth = { auth: { key }, budget: { capUsd: cap, spentUsd: () => falSpentUsd(ledger) } };
  const adapters = a.models.map((m) => ({ key: m, label: BAKEOFF_MODELS[m].label, adapter: BAKEOFF_MODELS[m].make(k) as ProviderAdapter }));
  const input = inputFor(a, png);
  const est = adapters.map((x) => ({ model: x.key, usd: x.adapter.estimateUsd?.(input) ?? 0 }));
  const total = est.reduce((s, x) => s + x.usd, 0);
  console.log(`bake-off: ${a.models.length} models x ${a.seconds} s, ${a.aspect}`);
  for (const e of est) console.log(`  ${e.model.padEnd(9)} ~$${e.usd.toFixed(2)}`);
  console.log(`  total     ~$${total.toFixed(2)} (fal spent so far $${falSpentUsd(ledger).toFixed(2)} of FAL_MAX_USD $${cap.toFixed(2)})`);
  if (!a.yes) { console.log("estimate only: add --yes to run (paid)"); return; }
  if (!key) throw new Error("FAL_KEY is not set in .env");
  execFileSync("node", [join(process.cwd(), "../../scripts/preflight.mjs")], { stdio: "inherit" }); // CLAUDE.md: before every paid step
  const dir = join(ledger, "..", "..", "bakeoff", new Date().toISOString().replace(/[:.]/g, "-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "keyframe.png"), png);
  const results: { model: string; label: string; file?: string; usd?: number; error?: string }[] = [];
  for (const x of adapters) {
    try {
      const { providerJobId } = await x.adapter.submit(input);
      const status = await pollUntilDone(x.adapter, providerJobId, 15 * 60_000);
      if (status.state !== "succeeded" || !status.outputUrl) throw new Error(status.error ?? "no video");
      const bytes = await fetchOutput(status.outputUrl);
      const p = await probeVideo(bytes);
      const usd = x.adapter.actualUsd?.(providerJobId, { width: p.width, height: p.height, seconds: p.duration }, input.params) ?? 0;
      appendFalSpend(ledger, { item: `bakeoff ${providerJobId.slice(providerJobId.indexOf("@") + 1)} ${p.duration.toFixed(1)}s ${p.width}x${p.height}`, costUsd: usd });
      const file = `${x.key}.mp4`;
      writeFileSync(join(dir, file), bytes);
      results.push({ model: x.key, label: x.label, file, usd });
      console.log(`  ${x.key}: done, $${usd.toFixed(2)}`);
    } catch (err) {
      results.push({ model: x.key, label: x.label, error: (err as Error).message.slice(0, 300) });
      console.log(`  ${x.key}: FAILED ${(err as Error).message.slice(0, 200)}`);
      if ((err as Error).name === "FalPausedError") break; // the cap: stop, never spend past it
    }
  }
  writeFileSync(join(dir, "report.json"), JSON.stringify({ prompt: a.prompt, seconds: a.seconds, aspect: a.aspect, results }, null, 2));
  writeFileSync(join(dir, "index.html"), page(a.prompt, results));
  console.log(`\nopen ${join(dir, "index.html")}`);
}

export function page(prompt: string, results: { model: string; label: string; file?: string; usd?: number; error?: string }[]): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const cells = results.map((r) => `<figure>${r.file ? `<video src="${esc(r.file)}" controls loop muted playsinline></video>` : `<div class="err">${esc(r.error ?? "failed")}</div>`}<figcaption><b>${esc(r.label)}</b>${r.usd != null ? ` · $${r.usd.toFixed(2)}` : ""}</figcaption></figure>`).join("\n");
  return `<!doctype html><meta charset="utf-8"><title>fal bake-off</title><style>body{font:14px system-ui;margin:16px;background:#fff;color:#111}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px}video{width:100%;border-radius:8px;background:#000}.err{padding:24px;background:#fee;border-radius:8px}figure{margin:0}</style><h1>Bake-off</h1><p>${esc(prompt)}</p><p><img src="keyframe.png" style="max-width:320px;border-radius:8px" alt="keyframe"></p><p><button onclick="document.querySelectorAll('video').forEach(v=>{v.currentTime=0;v.play()})">Play all from the start</button></p><main>${cells}</main>`;
}

if (process.argv[1]?.endsWith("falBakeoff.ts")) main().catch((err) => { console.error((err as Error).message); process.exit(1); });
