import { CONTINUITY_PROMPT_VERSION, CONTINUITY_SYSTEM, continuityPrompt, QuotaExceededError } from "@frameloop/llm";
import { checkContinuityReply, ContinuityReplySchema, scoreShot, type ShotVerdict } from "@frameloop/shared";
import { sha256 } from "@frameloop/shared/hash";
import { DelayedError, type Job as BullJob } from "bullmq";
import type { Deps } from "../deps";
import { publish } from "../events";
import { extractFrames } from "../media/frames";
import { loadReferences } from "./references";

/** How long to wait before retrying when the free LLM quota is used up. */
export const QUOTA_RETRY_MS = 30 * 60_000;
const FRACTIONS = [0.25, 0.75];

/**
 * Continuity checker (SPEC §6.3):
 * 1. 2 frames (25%, 75%) -> MinIO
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

  const frames = await extractFrames(await storage.get(job.node.outputKey), FRACTIONS);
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

  const cacheKey = sha256(Buffer.concat([...frames, ...refImages, Buffer.from(CONTINUITY_PROMPT_VERSION)]));
  const cached = await prisma.continuityResult.findFirst({ where: { cacheKey }, orderBy: { createdAt: "desc" } });

  let verdict: ShotVerdict;
  if (cached) {
    verdict = { score: cached.score, sameFace: cached.sameFace, outfitMatches: cached.outfitMatches, settingConsistent: cached.settingConsistent, reason: cached.reason };
    log.info({ cacheKey }, "continuity cache hit, no LLM call");
  } else {
    const p = (n: { params: unknown }) => n.params as Record<string, string>;
    const { value } = await deps.llm.structured(ContinuityReplySchema, {
      purpose: "continuity",
      system: CONTINUITY_SYSTEM,
      prompt: continuityPrompt({
        characters: refs.characters.map((c) => ({ description: p(c).description ?? "" })),
        location: refs.location ? { description: p(refs.location).description ?? "" } : undefined,
        action: p(refs.keyframe).action ?? "",
      }),
      images: [...refImages, ...frames].map((data) => ({ mimeType: "image/png", data })),
      projectId: job.projectId,
      check: checkContinuityReply,
    });
    verdict = scoreShot(value.frames);
  }

  await prisma.$transaction([
    prisma.continuityResult.create({ data: { nodeId: job.nodeId, jobId, cacheKey, framesKeys, ...verdict } }),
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
    if (err instanceof QuotaExceededError && job) {
      await deps.prisma.job.update({ where: { id: jobId }, data: { status: "waiting_quota", error: err.message } });
      await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId, status: "succeeded", message: err.message });
      await bull.moveToDelayed(Date.now() + QUOTA_RETRY_MS, token);
      throw new DelayedError();
    }
    const last = bull.attemptsMade + 1 >= (bull.opts.attempts ?? 1);
    if (last && job) {
      await deps.prisma.job.update({ where: { id: jobId }, data: { status: "failed", finishedAt: new Date(), error: (err as Error).message.slice(0, 2000) } });
      deps.logger.warn({ jobId, err: (err as Error).message }, "continuity check failed");
      return;
    }
    throw err;
  }
}
