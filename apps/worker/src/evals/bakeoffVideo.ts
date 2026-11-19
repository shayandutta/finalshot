import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { findUp, MODAL_H100_USD_PER_SEC } from "@frameloop/providers";
import { motionPrompt } from "@frameloop/shared";
import { env } from "../env";
import { flag } from "./common";

/**
 * pnpm bakeoff:video (Q8 step 2): the same 3 keyframes through both Modal models on an H100,
 * image-to-video, 5 s, 720p. Per clip: wall seconds, generation seconds, Modal $ (H100 seconds x
 * rate; the cold-start load is reported once per model). Writes out/bakeoff-video/<time>/index.html.
 * Real spend on your Modal credit: prints the plan and stops unless --yes.
 *   --keyframes a.png,b.png,c.png   (default: the 3 klein-4b images of the latest style bake-off)
 */
const MODELS = ["ltx2", "wan22"] as const;
const MOTIONS = [
  "She turns a page and lifts the mug to drink, eyes still on the book.",
  "He pulls the chain tight with both hands and spins the pedal once.",
  "Clouds drift slowly; the grass ripples in the wind along the road.",
];

async function defaultKeyframes(): Promise<string[]> {
  const root = join(findUp("out") ?? resolve(process.cwd(), "../../out"), "bakeoff");
  if (!existsSync(root)) return [];
  for (const run of (await readdir(root)).sort().reverse()) {
    const files = (await readdir(join(root, run))).filter((f) => f.endsWith("-klein-4b.png")).sort();
    if (files.length >= 3) return files.slice(0, 3).map((f) => join(root, run, f));
  }
  return [];
}

async function call(path: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const res = await fetch(`${env.MODAL_VIDEO_URL.replace(/\/$/, "")}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", "Modal-Key": env.MODAL_PROXY_KEY, "Modal-Secret": env.MODAL_PROXY_SECRET },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Modal ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text) as Record<string, unknown>;
}

interface Row { model: string; i: number; file?: string; wall: number; gen?: number; load?: number; usd?: number; audio?: boolean; error?: string }

async function main() {
  if (!env.MODAL_VIDEO_URL || !env.MODAL_PROXY_KEY) throw new Error("set MODAL_VIDEO_URL, MODAL_PROXY_KEY, MODAL_PROXY_SECRET (pnpm modal:deploy prints the URL)");
  const keyframes = flag("keyframes")?.split(",") ?? (await defaultKeyframes());
  if (keyframes.length < 3) throw new Error("need 3 keyframes: run `pnpm bakeoff:style --models klein-4b --yes` first, or pass --keyframes a,b,c");
  console.log(`Video bake-off: ${MODELS.length} models x ${keyframes.length} keyframes, 5 s, 1280x720, H100 ($${MODAL_H100_USD_PER_SEC}/s)`);
  console.log("  rough estimate: ~$0.4 of generation + 2 cold starts (~$0.3-0.7) on your Modal credit");
  if (!process.argv.includes("--yes")) {
    console.log("\nNothing run. Re-run with --yes.");
    return;
  }

  const dir = join(findUp("out") ?? resolve(process.cwd(), "../../out"), "bakeoff-video", new Date().toISOString().replace(/[:.]/g, "-"));
  await mkdir(dir, { recursive: true });
  const rows: Row[] = [];
  for (const model of MODELS) {
    for (const [i, kf] of keyframes.entries()) {
      const t0 = Date.now();
      try {
        const body = { model, image_b64: (await readFile(kf)).toString("base64"), prompt: motionPrompt(MOTIONS[i]!), seconds: 5, width: 1280, height: 720, seed: 4242 };
        const { call_id } = await call("/submit", { method: "POST", body: JSON.stringify(body) });
        let r: Record<string, unknown>;
        do {
          await new Promise((ok) => setTimeout(ok, 5000));
          r = await call(`/result/${String(call_id)}`);
        } while (r.state === "running");
        if (r.state !== "succeeded") throw new Error(String(r.error));
        const file = `${model}-${i + 1}.mp4`;
        await writeFile(join(dir, file), Buffer.from(String(r.video_b64), "base64"));
        rows.push({ model, i, file, wall: (Date.now() - t0) / 1000, gen: Number(r.gen_seconds), load: Number(r.load_seconds), usd: Number(r.usd_gen), audio: Boolean(r.audio) });
      } catch (err) {
        rows.push({ model, i, wall: (Date.now() - t0) / 1000, error: (err as Error).message });
      }
      const x = rows.at(-1)!;
      console.log(`${model.padEnd(6)} clip ${i + 1}  ${x.error ? `FAILED ${x.error}` : `wall ${x.wall.toFixed(0)}s · gen ${x.gen!.toFixed(0)}s · $${x.usd!.toFixed(3)}${x.audio ? " · audio" : ""}`}`);
    }
    const first = rows.find((r) => r.model === model && r.load);
    if (first) console.log(`${model.padEnd(6)} cold start (load into the H100): ${first.load!.toFixed(0)}s · $${(first.load! * MODAL_H100_USD_PER_SEC).toFixed(3)}`);
  }
  const cell = (m: string, i: number) => {
    const x = rows.find((r) => r.model === m && r.i === i)!;
    return x.file
      ? `<video src="${x.file}" controls loop muted></video><small>wall ${x.wall.toFixed(0)}s · gen ${x.gen!.toFixed(0)}s · $${x.usd!.toFixed(3)}${x.audio ? " · audio" : ""}</small>`
      : `<small>failed: ${x.error}</small>`;
  };
  const html = `<!doctype html><meta charset="utf-8"><title>Video bake-off</title>
<style>body{background:#0b0b0b;color:#ddd;font:14px system-ui;margin:24px}td{padding:8px;vertical-align:top}video{width:420px;border-radius:8px;display:block}small{color:#888}</style>
<h1>Video bake-off (Modal H100, i2v, 5 s, 720p)</h1>
<table><tr><th></th>${MODELS.map((m) => `<th>${m}</th>`).join("")}</tr>
${keyframes.map((_, i) => `<tr><th>${i + 1}</th>${MODELS.map((m) => `<td>${cell(m, i)}</td>`).join("")}</tr>`).join("\n")}
</table>`;
  await writeFile(join(dir, "index.html"), html);
  console.log(`\nContact sheet: ${join(dir, "index.html")}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
