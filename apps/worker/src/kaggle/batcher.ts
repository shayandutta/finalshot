import { followLogs, KAGGLE_MODEL_ID, framesFor, type KaggleBudget, type KaggleVideoAdapter, type ManifestShot } from "@frameloop/providers";
import { motionPrompt, renderAspect, sizeFor, type Camera } from "@frameloop/shared";
import { randomUUID } from "node:crypto";
import { access, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Deps } from "../deps";
import { transferKeys } from "@frameloop/db";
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
  imported?: string[]; // clips already imported from R2 while the run was going
  previews?: string[]; // TAEHV previews already shown
}

const FPS = 24;
const MAX_RUN_MS = 12.5 * 3_600_000; // Kaggle stops sessions after 12h
const MAX_START_ATTEMPTS = 3;
export const ORPHAN_LOCK_MS = 10 * 60_000;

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
  const followers = new Map<string, () => void>(); // runId -> stop following the live log

  /**
   * Follow the notebook's live log: FRAMELOOP|stage|... lines become progress
   * messages on every shot of the run within seconds; FRAMELOOP|shot|{...ok:false}
   * fails that shot (and refunds it) right away instead of at the end of the run.
   */
  async function follow(state: RunStateRecord) {
    if (followers.has(state.runId)) return;
    const jobs = await deps.prisma.job.findMany({ where: { id: { in: state.jobIds } }, select: { id: true, projectId: true, nodeId: true } });
    const stop = followLogs(cfg.adapter.config, cfg.adapter.config.kernelSlug, (raw) => {
      const line = raw.replace(/\x1b\[[0-9;]*m/g, "");
      const m = /FRAMELOOP\|(stage|shot)\|(.*)$/.exec(line);
      if (!m) return;
      if (m[1] === "stage") {
        for (const j of jobs) void publish(deps.redis, { projectId: j.projectId, nodeId: j.nodeId, jobId: j.id, status: "running", message: `Kaggle: ${m[2]}` });
        log.info({ runId: state.runId, progress: m[2] }, "kaggle progress");
        return;
      }
      try {
        const r = JSON.parse(m[2]!) as { shotId: string; ok: boolean; error?: string };
        if (!r.ok && state.jobIds.includes(r.shotId)) void failJob(deps, r.shotId, r.error ?? "shot failed on Kaggle");
      } catch { /* not JSON: ignore */ }
    });
    followers.set(state.runId, stop);
  }

  async function readyJobs() {
    const jobs = await deps.prisma.job.findMany({
      where: { kind: "generation", status: { in: ["queued", "waiting_quota"] }, providerJobId: null, node: { modelId: KAGGLE_MODEL_ID } },
      include: { node: true },
      orderBy: { createdAt: "asc" },
    });
    const ready = [];
    for (const job of jobs) {
      const kf = (await deps.prisma.edge.findMany({ where: { toNodeId: job.nodeId }, include: { from: true } })).map((e) => e.from).find((n) => n.type === "shot_keyframe");
      if (!kf) continue;
      // with R2 the run starts on Approve: keyframes still being made join through R2 as they pass
      const ok = kf.status === "succeeded" && kf.outputKey ? true : !!deps.transfer && ["idle", "queued", "running", "waiting_quota", "stale"].includes(kf.status);
      if (ok) ready.push({ job, keyframe: kf });
    }
    const projectId = ready[0]?.job.projectId;
    return ready.filter((r) => r.job.projectId === projectId).slice(0, cfg.maxShots);
  }

  /**
   * A worker that died while starting a run (e.g. restarted by a code reload) leaves the
   * "one run at a time" lock behind with no run state, and every later run would wait 13h.
   * Starting a run takes a few minutes at most, so a lock older than ORPHAN_LOCK_MS with no
   * run state is an orphan: release it.
   */
  async function releaseOrphanLock(): Promise<void> {
    const holder = await cfg.budget.holder();
    const age = await cfg.budget.lockAgeMs();
    if (!holder || age === null || age < ORPHAN_LOCK_MS) return;
    await cfg.budget.releaseOrphan(holder);
    log.warn({ runId: holder, ageMin: Math.round(age / 60_000) }, "released an orphaned Kaggle lock (its worker died before the run started)");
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
    const size = sizeFor(renderAspect((await deps.prisma.project.findUnique({ where: { id: batch[0]!.job.projectId }, select: { aspect: true } }))?.aspect)); // gap #13: scope films render 16:9
    try {
      const shots = await Promise.all(
        batch.map(async ({ job, keyframe }): Promise<ManifestShot & { image?: Buffer }> => {
          const params = job.node.params as { motionPrompt: string; durationSec: number; cameraMove?: string; cameraMoveText?: string; framingText?: string; light?: string; camera?: Camera; eyeLine?: string };
          return {
            shotId: job.id,
            keyframe: `${job.id}.png`,
            image: keyframe.status === "succeeded" && keyframe.outputKey ? await deps.storage.get(keyframe.outputKey) : undefined,
            prompt: motionPrompt(params.motionPrompt, params.cameraMove, params.cameraMoveText, params.framingText, { light: params.light, camera: params.camera, eyeLine: params.eyeLine }).slice(0, 800), // camera move (verbatim user words) + one simple motion (Wan dialect)
            seed: job.node.seed,
            width: size.width,
            height: size.height,
            numFrames: cfg.smoke ? 17 : framesFor(Math.min(params.durationSec, cfg.maxClipSeconds), FPS),
            fps: FPS,
          };
        }),
      );
      const steps = 3; // FastWan: 3-step DMD (the notebook uses its own fixed timesteps)
      if (deps.transfer) {
        for (const s of shots) {
          if (s.image) await deps.transfer.put(transferKeys.keyframe(s.shotId), s.image, "image/png");
          s.keyframeUrl = await deps.transfer.getUrl(transferKeys.keyframe(s.shotId), 13 * 3600);
          s.clipPutUrl = await deps.transfer.putUrl(transferKeys.clip(s.shotId), "video/mp4", 13 * 3600);
          s.previewPutUrl = await deps.transfer.putUrl(transferKeys.preview(s.shotId), "video/mp4", 13 * 3600);
        }
      }
      // the exact request per shot (prompt, frames, steps, size), like every other provider
      for (const s of shots) {
        await deps.prisma.job.update({ where: { id: s.shotId }, data: { request: { modelId: KAGGLE_MODEL_ID, prompt: s.prompt, seed: s.seed, width: s.width, height: s.height, numFrames: s.numFrames, fps: s.fps, steps, runId } } });
      }
      await cfg.adapter.startRun(runId, dir, shots, steps);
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

  /** R2: import every clip the moment Kaggle uploads it (the UI shows it while the run goes on). */
  async function importFinished(state: RunStateRecord): Promise<void> {
    if (!deps.transfer) return;
    // fast TAEHV previews replace the living-still preview the moment they land (final film never uses them)
    const previews = new Set(state.previews ?? []);
    for (const jobId of state.jobIds) {
      if (previews.has(jobId) || (state.imported ?? []).includes(jobId)) continue;
      const bytes = await deps.transfer.get(transferKeys.preview(jobId)).catch(() => null);
      if (!bytes) continue;
      const job = await deps.prisma.job.findUnique({ where: { id: jobId } });
      if (job) {
        const key = `projects/${job.projectId}/nodes/${job.nodeId}/preview-taehv.mp4`;
        await deps.storage.put(key, bytes, "video/mp4");
        await deps.prisma.node.update({ where: { id: job.nodeId }, data: { previewKey: key } });
        await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId, status: "running", message: "fast preview ready" });
      }
      previews.add(jobId);
    }
    const imported = new Set(state.imported ?? []);
    for (const jobId of state.jobIds) {
      if (imported.has(jobId)) continue;
      const bytes = await deps.transfer.get(transferKeys.clip(jobId)).catch(() => null);
      if (!bytes) continue;
      const job = await deps.prisma.job.findUnique({ where: { id: jobId } });
      if (job && job.status !== "succeeded" && job.status !== "failed") await completeJob(deps, jobId, { bytes, ext: "mp4", contentType: "video/mp4" });
      imported.add(jobId);
      log.info({ runId: state.runId, jobId }, "clip imported from R2 while the run continues");
    }
    if (imported.size !== (state.imported ?? []).length || previews.size !== (state.previews ?? []).length) {
      state.imported = [...imported];
      state.previews = [...previews];
      await deps.redis.set(stateKey, JSON.stringify(state), "KEEPTTL");
    }
  }

  async function poll(state: RunStateRecord): Promise<void> {
    await follow(state);
    await importFinished(state);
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
      if (state.imported?.includes(jobId)) continue; // already imported from R2
      const current = await deps.prisma.job.findUnique({ where: { id: jobId }, select: { status: true } });
      if (current?.status === "succeeded" || current?.status === "failed") continue; // e.g. its keyframe was rejected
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
    followers.get(state.runId)?.();
    followers.delete(state.runId);
    await deps.redis.del(stateKey);
    await cfg.budget.release(state.runId);
    await rm(state.dir, { recursive: true, force: true });
    log.info({ runId: state.runId, status, minutes: Math.round(elapsed / 60_000) }, "Kaggle run finished");
  }

  return {
    async tick(): Promise<void> {
      const state = await getState();
      if (state) return poll(state);
      await releaseOrphanLock();
      await maybeStart();
    },
    getState,
  };
}

export type KaggleBatcher = ReturnType<typeof createKaggleBatcher>;
