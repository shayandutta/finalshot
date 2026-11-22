import { CONTINUITY_PROMPT_VERSION, QuotaExceededError } from "@frameloop/llm";
import { applyKeyframeCheck, asksForCameraLook, type ShotVerdict } from "@frameloop/shared";
import { sha256 } from "@frameloop/shared/hash";
import { DelayedError, type Job as BullJob } from "bullmq";
import type { Deps } from "../deps";
import { publish } from "../events";
import { extractFrames, keyframeSimilarity } from "../media/frames";
import { JUDGE_FRAMES, judgeShot } from "./judge";
import { loadReferences } from "./references";
import { fullError } from "../generation/finalize";

/** How long to wait before retrying when the free LLM quota is used up. */
export const QUOTA_RETRY_MS = 30 * 60_000;

/**
 * Continuity checker (SPEC §6.3):
 * 1. 4 frames (start, 1/3, 2/3, end) -> MinIO
 * 2. references from the DAG (character sheets, location)
 * 3. cache key = sha256(frames + references + prompt version); hit -> reuse verdict, no LLM call
 * 4. one vision call per shot -> per-frame verdicts -> green / amber / red
 * 5. store + publish so the badge appears
 */
export async function processContinuity(deps: Deps, jobId: string): Promise<ShotVerdict | null> {
  const { prisma, storage } = deps;
  const job = await prisma.job.findUnique({ where: { id: jobId }, include: { node: true } });
  if (!job || job.status === "succeeded" || job.status === "failed") return null;
  const log = deps.logger.child({ jobId, nodeId: job.nodeId, projectId: job.projectId });
  if (!job.node.outputKey) throw new Error("shot video has no output to check");

  await prisma.job.update({ where: { id: jobId }, data: { status: "running", startedAt: job.startedAt ?? new Date(), attempts: { increment: 1 } } });

  const frames = await extractFrames(await storage.get(job.node.outputKey), JUDGE_FRAMES);
  const framesKeys = await Promise.all(
    frames.map(async (bytes, i) => {
      const key = `projects/${job.projectId}/nodes/${job.nodeId}/continuity/${jobId}-f${i + 1}.png`;
      await storage.put(key, bytes, "image/png");
      return key;
    }),
  );

  const refs = await loadReferences(prisma, job.nodeId);
  const refNodes = [...refs.characters, ...(refs.location ? [refs.location] : [])];
  const missing = refNodes.find((n) => !n.outputKey);
  if (missing) throw new Error(`reference ${missing.type} ${missing.id} has no image yet`);
  const refImages = await Promise.all(refNodes.map((n) => storage.get(n.outputKey!)));
  // continuity ACROSS shots: the keyframes of up to 2 other shots of this film (the first ones, then the nearest)
  const siblings = await prisma.node.findMany({
    where: { projectId: job.projectId, type: "shot_keyframe", outputKey: { not: null }, id: { not: refs.keyframe.id } },
    orderBy: { createdAt: "asc" }, take: 2, select: { outputKey: true },
  });
  const otherShots = await Promise.all(siblings.map((n) => storage.get(n.outputKey!)));

  const cacheKey = sha256(Buffer.concat([...frames, ...refImages, ...otherShots, Buffer.from(CONTINUITY_PROMPT_VERSION)]));
  const cached = await prisma.continuityResult.findFirst({ where: { cacheKey }, orderBy: { createdAt: "desc" } });

  let verdict: ShotVerdict;
  if (cached) {
    verdict = {
      score: cached.score, sameFace: cached.sameFace, outfitMatches: cached.outfitMatches, settingConsistent: cached.settingConsistent, reason: cached.reason,
      medium: (cached.medium ?? "photograph") as ShotVerdict["medium"], criteria: cached.criteria as unknown as ShotVerdict["criteria"],
      people: 1, samePersonRepeated: false, // not stored for clips; the keyframe gate checks them
      model: cached.judgeModel ?? undefined,
    };
    log.info({ cacheKey }, "continuity cache hit, no LLM call");
  } else {
    const p = (n: { params: unknown }) => n.params as Record<string, string>;
    verdict = await judgeShot(deps.llm, {
      frames,
      sheets: refImages.slice(0, refs.characters.length),
      location: refs.location ? refImages[refs.characters.length] : undefined,
      characters: refs.characters.map((c) => p(c).description ?? ""),
      locationText: refs.location ? p(refs.location).description : undefined,
      action: p(refs.keyframe).action ?? "",
      otherShots,
      // the clip is judged on gaze too (Ridge at Dawn s3: the keyframe looked away, the clip grinned into the lens)
      ...(refs.characters.length && !asksForCameraLook(`${p(refs.keyframe).firstFrame ?? ""} ${p(refs.keyframe).action ?? ""}`) ? { gaze: "nobody looks into the camera" } : {}),
      projectId: job.projectId,
    });
  }

  // programmatic first/last-frame check against the keyframe (free, no LLM)
  if (refs.keyframe.outputKey) {
    const sim = await keyframeSimilarity(await storage.get(job.node.outputKey), await storage.get(refs.keyframe.outputKey)).catch(() => null);
    if (sim) verdict = applyKeyframeCheck(verdict, sim);
  }

  await prisma.$transaction([
    prisma.continuityResult.create({ data: { nodeId: job.nodeId, jobId, cacheKey, framesKeys, ...stored(verdict), judgeVersion: CONTINUITY_PROMPT_VERSION } }),
    prisma.job.update({ where: { id: jobId }, data: { status: "succeeded", finishedAt: new Date(), costActual: 0, error: null } }),
  ]);
  log.info({ score: verdict.score, sameFace: verdict.sameFace, cached: Boolean(cached) }, "continuity checked");
  await publish(deps.redis, {
    projectId: job.projectId, nodeId: job.nodeId, jobId, status: job.node.status,
    continuity: { score: verdict.score, reason: verdict.reason },
  });
  return verdict;
}

/**
 * Retry rules: quota used up -> job "waiting_quota", try again in 30 min
 * (SPEC_ADDENDUM A3, never crash or drop). Other errors: BullMQ retries;
 * on the last attempt the job is marked failed (no credits involved).
 */
export async function handleContinuity(deps: Deps, bull: BullJob<{ jobId: string }>, token?: string): Promise<void> {
  const { jobId } = bull.data;
  try {
    await processContinuity(deps, jobId);
  } catch (err) {
    const job = await deps.prisma.job.findUnique({ where: { id: jobId } });
    // the full error, every time (judge errors used to vanish into "failed")
    deps.logger.warn({ jobId, nodeId: job?.nodeId, projectId: job?.projectId, attempt: bull.attemptsMade + 1, err: { name: (err as Error).name, message: (err as Error).message, stack: (err as Error).stack } }, "continuity check error");
    if (err instanceof QuotaExceededError && job) {
      // rate/quota limit: park the shot in waiting_quota (never fail it) and retry when the provider said, else in 30 min
      const delay = err.retryAfterMs ? Math.max(60_000, err.retryAfterMs) : QUOTA_RETRY_MS;
      await deps.prisma.job.update({ where: { id: jobId }, data: { status: "waiting_quota", error: err.message } });
      await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId, status: "succeeded", message: err.message });
      await bull.moveToDelayed(Date.now() + delay, token);
      throw new DelayedError();
    }
    const last = bull.attemptsMade + 1 >= (bull.opts.attempts ?? 1);
    if (last && job) {
      await deps.prisma.job.update({ where: { id: jobId }, data: { status: "failed", finishedAt: new Date(), error: fullError((err as Error).message) } });
      deps.logger.warn({ jobId, err: (err as Error).message }, "continuity check failed");
      return;
    }
    throw err;
  }
}

/** The verdict fields that have columns (people counts only matter to the keyframe gate). */
function stored(v: ShotVerdict) {
  // only real columns go to Prisma: accessories (and any other verdict extra) live in the criteria JSON.
  // (Ridge at Dawn, 2026-11-21: "Unknown argument `accessories`" lost 2 of 3 clip checks)
  const { people: _p, samePersonRepeated: _s, model, checks, interior: _i, shotMatch: _m, accessories, ...rest } = v;
  return { ...rest, criteria: { ...rest.criteria, ...(checks ? { checks } : {}), ...(accessories ? { accessories } : {}) } as never, judgeModel: model ?? null };
}
