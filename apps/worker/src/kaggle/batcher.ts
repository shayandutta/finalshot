import { KAGGLE_MODEL_ID, framesFor, type KaggleBudget, type KaggleVideoAdapter, type ManifestShot } from "@frameloop/providers";
import { randomUUID } from "node:crypto";
import { access, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Deps } from "../deps";
import { publish } from "../events";
import { completeJob, failJob } from "../generation/finalize";

export interface BatcherConfig {
  adapter: KaggleVideoAdapter;
  budget: KaggleBudget;
  maxShots: number; // KAGGLE_MAX_SHOTS_PER_RUN
  maxClipSeconds: number; // Wan on a T4 is slow: cap clip length
  smoke: boolean; // tiny clips for a quick end-to-end test
  runsDir: string; // local folder for inputs/outputs of each run
  stateKey?: string; // Redis key holding the active run
}

interface RunStateRecord {
  runId: string;
  jobIds: string[];
  startedAt: number;
  dir: string;
}

const FPS = 24;
const MAX_RUN_MS = 12.5 * 3_600_000; // Kaggle stops sessions after 12h
const MAX_START_ATTEMPTS = 3;

/**
 * Drives Kaggle video runs (SPEC_ADDENDUM A5). Called on a timer:
 * - a run is active -> poll it; when it ends, import clips and finish the jobs
 * - no run -> collect ready shot_video jobs of one project, check the weekly GPU
 *   budget, take the one-run lock, upload inputs, push the notebook
 * Run state lives in Redis, so a restarted worker picks up where it left off.
 */
export function createKaggleBatcher(deps: Deps, cfg: BatcherConfig) {
  const stateKey = cfg.stateKey ?? "frameloop:kaggle:active-run";
  const log = deps.logger.child({ component: "kaggle" });
  const getState = async () => JSON.parse((await deps.redis.get(stateKey)) ?? "null") as RunStateRecord | null;

  async function readyJobs() {
    const jobs = await deps.prisma.job.findMany({
      where: { kind: "generation", status: { in: ["queued", "waiting_quota"] }, providerJobId: null, node: { modelId: KAGGLE_MODEL_ID } },
      include: { node: true },
      orderBy: { createdAt: "asc" },
    });
    const ready = [];
    for (const job of jobs) {
      const kf = (await deps.prisma.edge.findMany({ where: { toNodeId: job.nodeId }, include: { from: true } })).map((e) => e.from).find((n) => n.type === "shot_keyframe");
      if (kf?.status === "succeeded" && kf.outputKey) ready.push({ job, keyframe: kf });
    }
    const projectId = ready[0]?.job.projectId;
    return ready.filter((r) => r.job.projectId === projectId).slice(0, cfg.maxShots);
  }

  async function maybeStart(): Promise<void> {
    const batch = await readyJobs();
    if (batch.length === 0) return;

    if ((await cfg.budget.usedThisWeek()) >= cfg.budget.weeklyMinutes) {
      for (const { job } of batch.filter((b) => b.job.status !== "waiting_quota")) {
        const message = `Kaggle weekly GPU budget reached (${cfg.budget.weeklyMinutes} min); resumes next week`;
        await deps.prisma.job.update({ where: { id: job.id }, data: { status: "waiting_quota", error: message } });
        await deps.prisma.node.update({ where: { id: job.nodeId }, data: { status: "waiting_quota" } });
        await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "waiting_quota", message });
      }
      return;
    }

    const runId = `run-${randomUUID().slice(0, 8)}`;
    if (!(await cfg.budget.acquire(runId))) return; // another worker owns the account's run
    const dir = join(cfg.runsDir, runId);
    try {
      const shots = await Promise.all(
        batch.map(async ({ job, keyframe }): Promise<ManifestShot & { image: Buffer }> => {
          const params = job.node.params as { motionPrompt: string; durationSec: number };
          const action = (keyframe.params as { action?: string }).action ?? "";
          return {
            shotId: job.id,
            keyframe: `${job.id}.png`,
            image: await deps.storage.get(keyframe.outputKey!),
            prompt: `${params.motionPrompt}. ${action}`.slice(0, 800),
            seed: job.node.seed,
            width: 832,
            height: 480,
            numFrames: cfg.smoke ? 17 : framesFor(Math.min(params.durationSec, cfg.maxClipSeconds), FPS),
            fps: FPS,
          };
        }),
      );
      await cfg.adapter.startRun(runId, dir, shots, cfg.smoke ? 12 : 30);
    } catch (err) {
      await cfg.budget.release(runId);
      const message = (err as Error).message;
      log.error({ runId, err: message }, "could not start Kaggle run");
      for (const { job } of batch) {
        const attempts = job.attempts + 1;
        await deps.prisma.job.update({ where: { id: job.id }, data: { attempts } });
        if (attempts >= MAX_START_ATTEMPTS) await failJob(deps, job.id, `Kaggle run could not start: ${message}`);
      }
      return;
    }

    const jobIds = batch.map((b) => b.job.id);
    await deps.prisma.job.updateMany({ where: { id: { in: jobIds } }, data: { status: "running", startedAt: new Date(), providerJobId: `${cfg.adapter.config.kernelSlug}#${runId}`, error: null } });
    await deps.prisma.node.updateMany({ where: { id: { in: batch.map((b) => b.job.nodeId) } }, data: { status: "running" } });
    await deps.redis.set(stateKey, JSON.stringify({ runId, jobIds, startedAt: Date.now(), dir } satisfies RunStateRecord), "PX", 14 * 3_600_000);
    for (const { job } of batch) {
      await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "running", message: `sent to Kaggle (${runId}, ${batch.length} shots)` });
    }
    log.info({ runId, shots: batch.length, projectId: batch[0]!.job.projectId }, "Kaggle run started");
  }

  async function poll(state: RunStateRecord): Promise<void> {
    const elapsed = Date.now() - state.startedAt;
    let status: Awaited<ReturnType<KaggleVideoAdapter["runStatus"]>>;
    try {
      status = await cfg.adapter.runStatus();
    } catch (err) {
      log.warn({ runId: state.runId, err: (err as Error).message }, "Kaggle status check failed, will retry");
      return;
    }
    if ((status === "queued" || status === "running") && elapsed < MAX_RUN_MS) return;

    const { results, outputDir, logTail } = await cfg.adapter.fetchResults(state.dir).catch((err: Error) => ({ results: null, outputDir: "", logTail: err.message }));
    await cfg.budget.addMinutes(Math.round((elapsed / 60_000) * 10) / 10);
    const sameRun = results?.runId === state.runId;

    for (const jobId of state.jobIds) {
      const r = sameRun ? results!.shots.find((s) => s.shotId === jobId) : undefined;
      const file = join(outputDir, "outputs", `${jobId}.mp4`);
      const exists = await access(file).then(() => true, () => false);
      if (r?.ok && exists) {
        await completeJob(deps, jobId, { bytes: await readFile(file), ext: "mp4", contentType: "video/mp4" });
      } else {
        const why = r?.error ?? (status === "complete" ? (results && !sameRun ? "Kaggle used an old dataset version" : "no clip for this shot") : `Kaggle run ${status === "error" ? "failed" : "timed out"}`);
        await failJob(deps, jobId, `${why}${logTail && !r ? ` · log: ${logTail.slice(-300)}` : ""}`);
      }
    }
    await deps.redis.del(stateKey);
    await cfg.budget.release(state.runId);
    await rm(state.dir, { recursive: true, force: true });
    log.info({ runId: state.runId, status, minutes: Math.round(elapsed / 60_000) }, "Kaggle run finished");
  }

  return {
    async tick(): Promise<void> {
      const state = await getState();
      if (state) await poll(state);
      else await maybeStart();
    },
    getState,
  };
}

export type KaggleBatcher = ReturnType<typeof createKaggleBatcher>;
