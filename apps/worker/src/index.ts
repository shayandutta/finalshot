import { randomUUID } from "node:crypto";
import { env } from "./env";
import { createPrisma, createStorage, createTransfer, transferConfigured } from "@frameloop/db";
import { createKaggleBudget, createNeuronBudget, FalKlingElements, FalKlingMotionControl, FalKlingVideoEdit, FalLoraFaceRefine, falSpentUsd, KAGGLE_MODEL_ID, kaggleConfigFromEnv, KlingLipSync, ProviderRegistry, SyncLipSync, type KaggleVideoAdapter } from "@frameloop/providers";
import { ledgerPath } from "@frameloop/llm";
import { join } from "node:path";
import { faceModelOn, performanceTransferOn, QUEUES, worldEditOn } from "@frameloop/shared";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { handleAssembly } from "./assembly/processor";
import { createKaggleBatcher } from "./kaggle/batcher";
import { handleContinuity } from "./continuity/processor";
import { handleMedia, requeueStuckMedia } from "./media/processMedia";
import type { Deps } from "./deps";
import { handleGeneration } from "./generation/processor";
import { wakePoll } from "./generation/poll";
import { createWorkerLlm } from "./llm";
import { recordEventsWith } from "./events";
import { logger } from "./logger";
import { startRelay } from "./outbox/relay";
import { createQueues } from "./queues";
import { startSweeper } from "./sweeper";
import { veoAdapterFromEnv } from "./generation/veoAdapter";
import { geminiImageAdapterFromEnv } from "./generation/geminiImageAdapter";

/**
 * Worker process: outbox relay -> BullMQ queues -> generation worker,
 * continuity and assembly workers, plus the sweeper.
 */
async function main() {
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null }); // BullMQ requires null
  const prisma = createPrisma();
  const transfer = transferConfigured(env) ? createTransfer(env) : undefined;
  // the fal cap (FAL_MAX_USD) covers clips and lip sync alike, from the ledger's "fal" lines
  const falCap = { capUsd: env.FAL_MAX_USD, spentUsd: () => falSpentUsd(ledgerPath()) };
  const deps: Deps = {
    prisma,
    redis,
    storage: createStorage(env),
    registry: new ProviderRegistry(env.PROVIDER_MODE, {
      cloudflare: {
        accountId: env.CF_ACCOUNT_ID,
        apiToken: env.CF_API_TOKEN,
        model: env.CF_IMAGE_MODEL,
        budget: createNeuronBudget(redis, env.CF_DAILY_NEURON_BUDGET),
      },
      kaggle: kaggleConfigFromEnv(process.env),
      modal: { url: env.MODAL_VIDEO_URL, proxyKey: env.MODAL_PROXY_KEY, proxySecret: env.MODAL_PROXY_SECRET },
      wancam: { url: env.MODAL_WANCAM_URL, proxyKey: env.MODAL_PROXY_KEY, proxySecret: env.MODAL_PROXY_SECRET, size: env.WANCAM_SIZE },
      // LTX-2.5 on Cloudflare needs an HTTPS link to the keyframe: a short-lived R2 presigned URL
      cloudflareVideo: { imageUrl: transfer ? async (png) => { const key = `cfv/${randomUUID()}.png`; await transfer.put(key, png, "image/png"); return transfer.getUrl(key, 3600); } : undefined },
      paid: {
        fal: { key: env.FAL_KEY, webhookUrl: env.FAL_WEBHOOK_URL || undefined },
        draftModel: env.SEEDANCE_DRAFT_MODEL,
        finalModel: env.SEEDANCE_FINAL_MODEL,
        openai: { apiKey: env.OPENAI_API_KEY, model: env.OPENAI_IMAGE_MODEL, quality: env.OPENAI_IMAGE_QUALITY },
        falBudget: falCap,
      },
    }),
    llm: createWorkerLlm(prisma, env, logger, redis), // the shared quota registry lives in Redis
    logger,
    transfer, // R2 for Kaggle (early start + clip-by-clip) and Cloudflare LTX image links
    gimage: geminiImageAdapterFromEnv(), // parity P1: KEYFRAME_ENGINE=gemini + Vertex -> Gemini 3 Pro Image (3.1 Flash on 429)
    veo: veoAdapterFromEnv(), // A1/Part 6: PREMIUM_VIDEO=all|hero (PREMIUM_HERO=1 = hero) + Vertex -> Veo 3.1 Fast
    // trained face model (FACE_MODEL=1 + FAL_KEY): the LoRA face-refine pass, under the same FAL_MAX_USD cap
    ...(faceModelOn(process.env) && env.FAL_KEY ? { faceRefine: new FalLoraFaceRefine({ key: env.FAL_KEY }, { capUsd: env.FAL_MAX_USD, spentUsd: () => falSpentUsd(ledgerPath()) }) } : {}),
    // lip-sync stream: speaking shots synced to the user's own voice (fal Kling lipsync, Sync lipsync-2 outside 2-10 s)
    // gap #14: Kling Elements (inline on fal Kling 3 clips; $0 per element as fal states no charge; KLING_ELEMENTS=0 turns it off)
    ...(env.FAL_KEY && process.env.KLING_ELEMENTS !== "0" ? { identityElement: new FalKlingElements({ key: env.FAL_KEY }) } : {}),
    ...(env.FAL_KEY ? { lipSync: { kling: new KlingLipSync({ key: env.FAL_KEY }, falCap), sync: new SyncLipSync({ key: env.FAL_KEY }, falCap) } } : {}),
    // gaps #19 / #20 (off by default): world edit of the real M1 video (Kling O1 Edit; WORLD_EDIT_MODEL may name the
    // standard tier) and performance transfer (Kling 3 Motion Control), under the same FAL_MAX_USD cap
    ...(env.FAL_KEY && worldEditOn(process.env) ? { videoEdit: new FalKlingVideoEdit({ key: env.FAL_KEY }, falCap, {}, process.env.WORLD_EDIT_MODEL || undefined) } : {}),
    ...(env.FAL_KEY && performanceTransferOn(process.env) ? { performance: new FalKlingMotionControl({ key: env.FAL_KEY }, falCap) } : {}),
  };
  await deps.prisma.$queryRaw`SELECT 1`;
  recordEventsWith(prisma);

  const queues = createQueues(redis);
  const stopRelay = startRelay(deps.prisma, queues, logger);
  const stopSweeper = startSweeper(deps);
  // fal webhooks (off unless FAL_WEBHOOK_URL): the API verifies + dedupes, we only wake the poll early
  if (env.FAL_WEBHOOK_URL) {
    const sub = new Redis(env.REDIS_URL);
    await sub.subscribe("fal:webhook");
    sub.on("message", (_channel, requestId: string) => wakePoll(requestId));
  }
  const generation = new Worker(QUEUES.generation, (job, token) => handleGeneration(deps, job, token), {
    connection: redis,
    concurrency: 4,
  });
  generation.on("error", (err) => logger.error({ err }, "generation worker error"));
  // one vision call per shot; low concurrency keeps us under free-tier rate limits
  const continuity = new Worker(QUEUES.continuity, (job, token) => handleContinuity(deps, job, token), {
    connection: redis,
    concurrency: 2,
  });
  continuity.on("error", (err) => logger.error({ err }, "continuity worker error"));
  // ffmpeg re-encodes every shot; one film at a time keeps the laptop responsive
  const assembly = new Worker(QUEUES.assembly, (job, token) => handleAssembly(deps, job, token), { connection: redis, concurrency: 1 });
  assembly.on("error", (err) => logger.error({ err }, "assembly worker error"));
  // CMS uploads: poster / preview / optimized versions with ffmpeg, one at a time
  const media = new Worker(QUEUES.media, (job) => handleMedia(deps, job), { connection: redis, concurrency: 1 });
  media.on("error", (err) => logger.error({ err }, "media worker error"));
  await requeueStuckMedia(deps, queues.media);

  // Kaggle video runs (free mode): one batch at a time, polled on a timer, never overlapping ticks
  let stopKaggle = () => {};
  if (deps.registry.has(KAGGLE_MODEL_ID)) {
    const batcher = createKaggleBatcher(deps, {
      adapter: deps.registry.get(KAGGLE_MODEL_ID) as KaggleVideoAdapter,
      budget: createKaggleBudget(redis, env.KAGGLE_WEEKLY_GPU_MINUTES_BUDGET),
      maxShots: env.KAGGLE_MAX_SHOTS_PER_RUN,
      maxClipSeconds: env.KAGGLE_MAX_CLIP_SECONDS,
      smoke: env.KAGGLE_SMOKE,
      runsDir: join(process.cwd(), "../../.kaggle-runs"),
    });
    let busy = false;
    const timer = setInterval(() => {
      if (busy) return;
      busy = true;
      batcher.tick().catch((err) => logger.error({ err }, "kaggle batcher failed")).finally(() => (busy = false));
    }, env.KAGGLE_POLL_SECONDS * 1000);
    stopKaggle = () => clearInterval(timer);
  }

  logger.info({ providerMode: env.PROVIDER_MODE, kaggle: deps.registry.has(KAGGLE_MODEL_ID) }, "worker ready");

  const shutdown = async () => {
    logger.info("worker shutting down");
    stopRelay();
    stopSweeper();
    stopKaggle();
    await Promise.all([generation.close(), continuity.close(), assembly.close(), media.close()]);
    await Promise.all(Object.values(queues).map((q) => q.close()));
    await Promise.all([deps.prisma.$disconnect(), redis.quit()]);
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  logger.error({ err }, "worker failed to start");
  process.exit(1);
});
