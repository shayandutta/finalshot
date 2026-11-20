import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createKaggleBudget, findUp, framesFor, KaggleVideoAdapter, kaggleConfigFromEnv } from "@frameloop/providers";
import { motionPrompt } from "@frameloop/shared";
import { loadEnv } from "@frameloop/db";
import { Redis } from "ioredis";

/**
 * pnpm kaggle:bench (Q8 step 5): one timed FastWan run on Kaggle with N shots from the Paratha
 * keyframes (9:16, 480x832), no R2. Reports wall time from push to finished, per-clip seconds and
 * GPU, and saves the clips to out/kaggle-bench/<time>/. Uses real Kaggle GPU minutes: --yes.
 *   --shots 4 --seconds 3
 */
const arg = (name: string, d: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1]! : d;
};

async function main() {
  loadEnv();
  const shots = Number(arg("shots", "4"));
  const seconds = Number(arg("seconds", "3"));
  const cfg = kaggleConfigFromEnv(process.env);
  const adapter = new KaggleVideoAdapter(cfg);
  console.log(`Kaggle bench: ${shots} shots x ${seconds}s (${framesFor(seconds, 24)} frames, 480x832), FastWan 3-step`);
  if (!process.argv.includes("--yes")) { console.log("Uses real Kaggle GPU minutes. Re-run with --yes."); return; }

  const redis = new Redis(process.env.REDIS_URL!);
  const budget = createKaggleBudget(redis, Number(process.env.KAGGLE_WEEKLY_GPU_MINUTES_BUDGET ?? 1500));
  const runId = `bench-${Date.now().toString(36)}`;
  if (!(await budget.acquire(runId))) { console.log(`A Kaggle run is in progress (${await budget.holder()}); try later.`); await redis.quit(); return; }
  const out = join(findUp("out") ?? resolve(process.cwd(), "../../out"), "kaggle-bench", new Date().toISOString().replace(/[:.]/g, "-"));
  await mkdir(out, { recursive: true });
  const paratha = join(findUp("evals") ?? resolve(process.cwd(), "../../evals"), "judge/bad/paratha");
  const actions = ["He tears a piece of paratha and chews slowly.", "He lifts the plate and looks at it.", "He leans back against the pillow and smiles.", "He wipes his fingers on a napkin."];
  try {
    const list = await Promise.all(Array.from({ length: shots }, async (_, i) => ({
      shotId: `bench-${i + 1}`, keyframe: `bench-${i + 1}.png`, image: await readFile(join(paratha, `keyframe${(i % 3) + 1}.png`)),
      prompt: motionPrompt(actions[i % actions.length]!, "medium"), seed: 100 + i, width: 480, height: 832, numFrames: framesFor(seconds, 24), fps: 24,
    })));
    const t0 = Date.now();
    await adapter.startRun(runId, out, list, 3);
    const pushed = (Date.now() - t0) / 1000;
    console.log(`pushed in ${pushed.toFixed(0)}s; running...`);
    // a laptop network blip must not end the measurement: retry the status check
    const statusOf = async () => { for (let i = 0; ; i++) { try { return await adapter.runStatus(); } catch (e) { if (i >= 30) throw e; await new Promise((r) => setTimeout(r, 20_000)); } } };
    let status = await statusOf();
    while (status === "queued" || status === "running") {
      await new Promise((r) => setTimeout(r, 20_000));
      status = await statusOf();
      process.stdout.write(`\r${((Date.now() - t0) / 60_000).toFixed(1)} min · ${status}   `);
    }
    const wall = (Date.now() - t0) / 1000;
    await budget.addMinutes(Math.round((wall / 60) * 10) / 10); // bench runs use the same weekly GPU quota as films
    const { results, outputDir, logTail } = await adapter.fetchResults(out);
    console.log(`\n\nKaggle status: ${status} · wall ${(wall / 60).toFixed(1)} min (push ${pushed.toFixed(0)}s)`);
    if (!results) { console.log("no results.json; log tail:\n", logTail.slice(-1500)); return; }
    const raw = JSON.parse(await readFile(join(outputDir, "outputs", "results.json"), "utf8")) as { gpus?: number; seconds?: number; vaeFallbacks?: number; shots: { shotId: string; ok: boolean; seconds?: number; gpu?: number; error?: string; decodeSeconds?: number; previewSeconds?: number; vaeDecode?: string }[] };
    console.log(`notebook: ${raw.gpus ?? "?"} GPU(s), ${raw.seconds ?? "?"}s inside the notebook, fp16->fp32 decode fallbacks: ${raw.vaeFallbacks ?? "?"}`);
    for (const s of raw.shots) {
      console.log(`  ${s.shotId}  ${s.ok ? "ok" : "FAILED"}  ${s.seconds ?? "?"}s  gpu ${s.gpu ?? "?"}  decode ${s.decodeSeconds ?? "?"}s ${s.vaeDecode ?? ""}  preview ${s.previewSeconds ?? "-"}s${s.error ? `  ${s.error.slice(0, 160)}` : ""}`);
      if (s.ok) await cp(join(outputDir, "outputs", `${s.shotId}.mp4`), join(out, `${s.shotId}.mp4`)).catch(() => undefined);
    }
    await writeFile(join(out, "bench.json"), JSON.stringify({ shots, seconds, status, wallSeconds: wall, pushSeconds: pushed, notebook: raw }, null, 2));
    console.log(`\nClips + bench.json: ${out}`);
  } finally {
    await budget.release(runId);
    await redis.quit();
  }
}

main().catch((err) => { console.error((err as Error).message); process.exitCode = 1; });
