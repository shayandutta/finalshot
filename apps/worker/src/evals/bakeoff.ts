import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { CloudflareImageAdapter, CF_EXTRA_MODELS, createNeuronBudget, estimateNeuronsFor, findUp, GptImageAdapter, type GenInput, type ProviderAdapter } from "@frameloop/providers";
import { imageModel, realisticPrompt, usd } from "@frameloop/shared";
import { Redis } from "ioredis";
import { env } from "../env";
import { fetchOutput, pollUntilDone } from "../generation/poll";
import { flag } from "./common";

/**
 * pnpm bakeoff:style (QUICKSTART_MASTERPLAN §5.10 item 9): 3 fixed ideas through every image
 * model this machine has keys for, with the realism prompt adapter. Writes ONE contact sheet
 * (out/bakeoff/<time>/index.html) with model, cost and time under each image, for a human to
 * review. Real provider calls: it prints the plan and stops unless you pass --yes.
 *   --models klein-4b,klein-9b,dev,gpt-image   (default: all available except flux-2-dev, which
 *                                               alone costs more than the free daily neurons)
 */
const IDEAS = [
  { id: "indoor-night", subject: "medium shot. A woman in her thirties in a navy wool cardigan reads a paperback at a kitchen table late at night, one hand around a mug of tea", setting: "Setting: a small rented kitchen, a single pendant lamp over the table, blue light from the street through the window" },
  { id: "outdoor-day", subject: "medium shot. A man in his sixties in a faded green work jacket repairs a bicycle chain on the pavement, squinting at the links", setting: "Setting: a quiet residential street on a bright overcast morning, parked cars and a hedge behind him" },
  { id: "landscape", subject: "wide shot. A narrow road winds through empty grassland towards distant hills", setting: "Setting: late afternoon, low sun from the side, long shadows, a few clouds" },
];
const W = 1024, H = 576;

async function main() {
  const wanted = flag("models")?.split(",");
  const redis = new Redis(env.REDIS_URL);
  const budget = createNeuronBudget(redis, env.CF_DAILY_NEURON_BUDGET); // shared with the worker: the bake-off counts toward today's cap
  const candidates: { key: string; adapter: ProviderAdapter; estimate: () => string; neurons: number }[] = [];
  if (env.CF_ACCOUNT_ID && env.CF_API_TOKEN) {
    for (const model of [env.CF_IMAGE_MODEL, ...CF_EXTRA_MODELS]) {
      const key = model.split("/").pop()!.replace("flux-2-", "");
      const def = wanted ? wanted.includes(key) : key !== "dev";
      if (!def) continue;
      const n = estimateNeuronsFor(model, W, H, 0);
      candidates.push({ key, adapter: new CloudflareImageAdapter({ accountId: env.CF_ACCOUNT_ID, apiToken: env.CF_API_TOKEN, model, budget }), neurons: n, estimate: () => `~${Math.round(n)} neurons` });
    }
  }
  if (env.OPENAI_API_KEY && (!wanted || wanted.includes("gpt-image"))) {
    candidates.push({ key: "gpt-image", adapter: new GptImageAdapter({ apiKey: env.OPENAI_API_KEY, model: env.OPENAI_IMAGE_MODEL, quality: env.OPENAI_IMAGE_QUALITY }), neurons: 0, estimate: () => "~$0.08" });
  }
  if (!candidates.length) throw new Error("no image model keys found (CF_ACCOUNT_ID/CF_API_TOKEN or OPENAI_API_KEY)");

  const neurons = candidates.reduce((s, c) => s + c.neurons, 0) * IDEAS.length;
  const usedToday = await budget.usedToday();
  console.log(`Bake-off: ${IDEAS.length} ideas x ${candidates.length} models = ${IDEAS.length * candidates.length} images at ${W}x${H}`);
  for (const c of candidates) console.log(`  ${c.key.padEnd(10)} ${c.estimate()} each${imageModel(c.adapter.id)?.licence.commercial === false ? "  (non-commercial licence)" : ""}`);
  console.log(`  Cloudflare: ~${Math.round(neurons)} neurons; used today ${Math.round(usedToday)} of ${env.CF_DAILY_NEURON_BUDGET}`);
  if (!process.argv.includes("--yes")) { console.log("\nNothing generated. Re-run with --yes to spend it."); await redis.quit(); return; }

  const dir = join(findUp("out") ?? resolve(process.cwd(), "../../out"), "bakeoff", new Date().toISOString().replace(/[:.]/g, "-"));
  await mkdir(dir, { recursive: true });
  const cells: { idea: string; model: string; file?: string; cost: string; seconds: number; error?: string; prompt: string }[] = [];
  for (const idea of IDEAS) {
    const prompt = realisticPrompt({ subject: idea.subject, setting: idea.setting, camera: idea.id === "landscape" ? "wide" : "medium" });
    for (const c of candidates) {
      const input: GenInput = { nodeType: "shot_keyframe", prompt, seed: 4242, width: W, height: H, refImages: [], params: {} };
      const t0 = Date.now();
      try {
        const { providerJobId } = await c.adapter.submit(input);
        const status = await pollUntilDone(c.adapter, providerJobId);
        if (status.state !== "succeeded" || !status.outputUrl) throw new Error(status.error ?? "no output");
        const file = `${idea.id}-${c.key}.png`;
        await writeFile(join(dir, file), await fetchOutput(status.outputUrl));
        cells.push({ idea: idea.id, model: c.key, file, cost: status.costUsd !== undefined ? usd(status.costUsd) : c.estimate(), seconds: (Date.now() - t0) / 1000, prompt });
      } catch (err) {
        cells.push({ idea: idea.id, model: c.key, cost: "-", seconds: (Date.now() - t0) / 1000, error: (err as Error).message, prompt });
      }
      const last = cells.at(-1)!;
      console.log(`${idea.id.padEnd(13)} ${c.key.padEnd(10)} ${last.error ? `FAILED ${last.error}` : `${last.seconds.toFixed(1)}s ${last.cost}`}`);
    }
  }
  const esc = (t: string) => t.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
  const html = `<!doctype html><meta charset="utf-8"><title>Style bake-off</title>
<style>body{background:#0b0b0b;color:#ddd;font:14px system-ui;margin:24px}table{border-collapse:collapse}td,th{padding:8px;vertical-align:top}img{width:360px;display:block;border-radius:8px}small{color:#888}details{max-width:360px}</style>
<h1>Style bake-off</h1><p>${new Date().toISOString()} · ${W}x${H} · seed 4242 · realism prompt adapter</p>
<table><tr><th></th>${candidates.map((c) => `<th>${esc(c.key)}${imageModel(c.adapter.id)?.licence.commercial === false ? "<br><small>non-commercial licence</small>" : ""}</th>`).join("")}</tr>
${IDEAS.map((i) => `<tr><th>${i.id}</th>${candidates.map((c) => {
    const x = cells.find((y) => y.idea === i.id && y.model === c.key)!;
    return `<td>${x.file ? `<img src="${x.file}">` : `<small>failed: ${esc(x.error ?? "")}</small>`}<small>${esc(c.key)} · ${esc(x.cost)} · ${x.seconds.toFixed(1)}s</small></td>`;
  }).join("")}</tr><tr><td></td><td colspan="${candidates.length}"><details><summary><small>prompt</small></summary><small>${esc(cells.find((y) => y.idea === i.id)!.prompt)}</small></details></td></tr>`).join("\n")}
</table>`;
  await writeFile(join(dir, "index.html"), html);
  console.log(`\nContact sheet: ${join(dir, "index.html")}`);
  await redis.quit();
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
