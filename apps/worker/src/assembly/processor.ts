import { outputKey } from "@frameloop/db";
import { PermanentError } from "@frameloop/providers";
import { DelayedError, type Job as BullJob } from "bullmq";
import type { Deps } from "../deps";
import { publish } from "../events";
import { completeJob, failJob } from "../generation/finalize";
import { videoSizeFor } from "@frameloop/shared";
import { probeVideo } from "../media/frames";
import { assembleFilm } from "./assemble";
import { clipTiming, filmSegments, finishEnabled, finishFilm, finishOptions, finisherFromEnv, rawFilmKey } from "./finish";

const WAIT_MS = 3_000;
const MAX_WAIT_MS = 48 * 60 * 60_000; // shots may wait for a daily quota reset
const IN_FLIGHT = new Set(["queued", "running", "waiting_quota"]);

/**
 * final_film job: wait for every connected shot video, download them in
 * order (params.shotOrder first, then any other inputs by creation time),
 * assemble, then the same completeJob as generation (MinIO + capture credits).
 */
export async function processAssembly(deps: Deps, bull: BullJob<{ jobId: string }>, token?: string): Promise<void> {
  const { prisma } = deps;
  const job = await prisma.job.findUnique({ where: { id: bull.data.jobId }, include: { node: true } });
  if (!job || job.status === "succeeded" || job.status === "failed") return;
  const log = deps.logger.child({ jobId: job.id, nodeId: job.nodeId, projectId: job.projectId });

  const filmParams = job.node.params as { shotOrder?: string[]; onlyOrdered?: boolean; finish?: boolean };
  const shots = (await prisma.edge.findMany({ where: { toNodeId: job.nodeId }, include: { from: true } }))
    .map((e) => e.from)
    // Re-render final: only the approved shots (listed in shotOrder) make the film
    .filter((s) => !filmParams.onlyOrdered || (filmParams.shotOrder ?? []).includes(s.id))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  if (shots.length === 0) throw new PermanentError("the final film has no shot videos connected");

  const pending = shots.filter((s) => s.status !== "succeeded");
  if (pending.length > 0) {
    const blocked = pending.find((s) => !IN_FLIGHT.has(s.status));
    if (blocked) throw new PermanentError(`shot video ${blocked.id} is ${blocked.status}; generate it first`);
    if (Date.now() - job.createdAt.getTime() > MAX_WAIT_MS) throw new PermanentError("waited too long for the shots");
    await bull.moveToDelayed(Date.now() + WAIT_MS, token);
    throw new DelayedError();
  }

  const order = (filmParams.shotOrder ?? []).filter((id) => shots.some((s) => s.id === id));
  const ordered = [...order.map((id) => shots.find((s) => s.id === id)!), ...shots.filter((s) => !order.includes(s.id))];

  await prisma.job.update({ where: { id: job.id }, data: { status: "running", startedAt: job.startedAt ?? new Date(), attempts: { increment: 1 } } });
  await prisma.node.update({ where: { id: job.nodeId }, data: { status: "running" } });
  await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "running", progress: 0 });

  const clips = await Promise.all(ordered.map((s) => deps.storage.get(s.outputKey!)));
  // R5: the film size comes from the plan (aspect + the live video model's resolution), never from
  // a clip (a 480p living still first made a 720p film 480p: Mountain Wanderer). Every clip is
  // scaled and cropped to it. Keep their audio.
  const probes = await Promise.all(clips.map(probeVideo));
  const project = await prisma.project.findUnique({ where: { id: job.projectId }, select: { aspect: true } });
  const live = ordered.find((s) => s.modelId !== "still:ffmpeg");
  const size = videoSizeFor(project?.aspect, live?.modelId);
  const film = await assembleFilm(clips, size, probes.map((p) => p.audio));
  log.info({ shots: ordered.length, bytes: film.length }, "film assembled");
  // A7 finishing: off by default (FINISH_ENABLED=1 or params.finish); off -> the film above, untouched
  let output = film;
  if (finishEnabled(process.env, filmParams.finish)) {
    const segments = filmSegments(await Promise.all(clips.map(clipTiming)));
    const finished = await finishFilm(film, segments, { enabled: true, finisher: finisherFromEnv(process.env), logger: log, options: finishOptions(process.env) });
    output = finished.film;
    // keep BOTH files: the raw film next to the finished one, so the first video runs can compare them
    if (finished.record?.applied) {
      const rawKey = rawFilmKey(outputKey(job.projectId, job.nodeId, job.id, "mp4"));
      await deps.storage.put(rawKey, film, "video/mp4");
      finished.record.rawKey = rawKey;
    }
    const request = (job.request && typeof job.request === "object" && !Array.isArray(job.request) ? job.request : {}) as Record<string, unknown>;
    await prisma.job.update({ where: { id: job.id }, data: { request: { ...request, finish: finished.record } as object } });
  }
  await completeJob(deps, job.id, { bytes: output, ext: "mp4", contentType: "video/mp4" });
}

/** Same retry rules as generation: permanent or last attempt -> failed + credits released. */
export async function handleAssembly(deps: Deps, bull: BullJob<{ jobId: string }>, token?: string): Promise<void> {
  try {
    await processAssembly(deps, bull, token);
  } catch (err) {
    if (err instanceof DelayedError) throw err;
    const last = bull.attemptsMade + 1 >= (bull.opts.attempts ?? 1);
    if (err instanceof PermanentError || last) {
      await failJob(deps, bull.data.jobId, (err as Error).message);
      return;
    }
    throw err;
  }
}
