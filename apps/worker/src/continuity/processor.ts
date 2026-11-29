import { CLIP_CHECK_VERSION, CONTINUITY_PROMPT_VERSION, QuotaExceededError, VIDEO_JUDGE_VERSION } from "@frameloop/llm";
import { applyKeyframeCheck, FIRST_FRAME_MIN, judgedBy, type ClipResult, type ShotVerdict } from "@frameloop/shared";
import { sha256 } from "@frameloop/shared/hash";
import { DelayedError, type Job as BullJob } from "bullmq";
import type { Deps } from "../deps";
import { publish } from "../events";
import { extractFrames, keyframeSimilarity, probeVideo } from "../media/frames";
import { judgeClipWithVideo, videoJudgeOn } from "./videoJudge";
import { judgeShot } from "./judge";
import { loadReferences } from "./references";
import { CLIP_FRAMES, clipFailed, clipJudgeInput } from "./clipCheck";
import type { TakeAxes, TakeCheck } from "./retake";
import { fullError } from "../generation/finalize";
import { clipMotion } from "../media/motion";
import { nearStillRule, type MotionPlanParams, type NearStillResult } from "./nearStill";
import { judgeClipMotion, type MotionJudgePlan, type MotionJudgeResult } from "./motionJudge";
import { checkClipContact, contactSoftProblem, type ContactCheckRecord, type ContactShotPlan } from "./contactJudge";
import { checkClipSurreal, surrealSoftProblem, type SurrealCheckRecord, type SurrealShotPlan } from "./surrealJudge";

/** How long to wait before retrying when the free LLM quota is used up. */
export const QUOTA_RETRY_MS = 30 * 60_000;

/** Stored on every clip verdict and part of its cache key: the continuity prompt + the clip check prompt. */
export const CLIP_JUDGE_VERSION = `${CONTINUITY_PROMPT_VERSION}+${CLIP_CHECK_VERSION}`;

export interface ClipCheck {
  verdict: ShotVerdict & { clip?: ClipResult };
  cacheKey: string;
  framesKeys: string[];
  cached: boolean;
  judgedBy: string;
  /** the near-still check (free, ffmpeg): null when it could not run (it never blocks a clip) */
  motion: NearStillResult | null;
  /** item 1 (ACTION_MOTION_PLAN): the motion judge (free, ffmpeg): energy vs intensity, slow-mo, camera fit, contact; null = could not run */
  motionJudge?: MotionJudgeResult | null;
  /** gap #6: "did the hit land" (contact-v1) on contact shots only; undefined = not a contact shot; no verdict = error / quota */
  contact?: ContactCheckRecord;
  /** gap #17: did the planned mid-shot impossible event happen (surreal-v1)? undefined = no such event in the shot */
  surreal?: SurrealCheckRecord;
}

/**
 * The clip verdict's cache key: frames + references + other shots + the prompt versions. VIDEO_JUDGE=1 (harness 1129)
 * gets its own key (the whole clip + the video judge's version); without a video it is the key it always was.
 */
export function clipCacheKey(images: Buffer[], video?: Buffer): string {
  return sha256(Buffer.concat([...images, Buffer.from(video ? `${CLIP_JUDGE_VERSION}+${VIDEO_JUDGE_VERSION}+${sha256(video)}` : CLIP_JUDGE_VERSION)]));
}

/**
 * One clip's check (SPEC §6.3 + Desert Sunset item 4), shared by the continuity job and the CLIP_RETAKE path:
 * 1. 5 frames (start, 25%, 50%, 75%, end) -> MinIO
 * 2. references from the DAG (character sheets: people and animals; location)
 * 3. cache key = sha256(frames + references + prompt versions); hit -> reuse verdict, no LLM call
 * 4. one vision call: the continuity questions + the bodies over time -> green / amber / red
 * 5. the programmatic first/last-frame check against the keyframe
 * Nothing is stored here; the caller stores the result (clipResultData).
 */
export async function checkClip(deps: Deps, args: { projectId: string; videoNodeId: string; video: Buffer; jobId: string }): Promise<ClipCheck> {
  const { prisma, storage } = deps;
  const frames = await extractFrames(args.video, CLIP_FRAMES);
  const framesKeys = await Promise.all(
    frames.map(async (bytes, i) => {
      const key = `projects/${args.projectId}/nodes/${args.videoNodeId}/continuity/${args.jobId}-f${i + 1}.png`;
      await storage.put(key, bytes, "image/png");
      return key;
    }),
  );

  const refs = await loadReferences(prisma, args.videoNodeId);
  const refNodes = [...refs.characters, ...(refs.location ? [refs.location] : [])];
  const missing = refNodes.find((n) => !n.outputKey);
  if (missing) throw new Error(`reference ${missing.type} ${missing.id} has no image yet`);
  const refImages = await Promise.all(refNodes.map((n) => storage.get(n.outputKey!)));
  // continuity ACROSS shots: the keyframes of up to 2 other shots of this film (the first ones, then the nearest)
  const siblings = await prisma.node.findMany({
    where: { projectId: args.projectId, type: "shot_keyframe", outputKey: { not: null }, id: { not: refs.keyframe.id } },
    orderBy: { createdAt: "asc" }, take: 2, select: { outputKey: true },
  });
  const otherShots = await Promise.all(siblings.map((n) => storage.get(n.outputKey!)));

  const video = videoJudgeOn();
  const cacheKey = clipCacheKey([...frames, ...refImages, ...otherShots], video ? args.video : undefined);
  const cached = await prisma.continuityResult.findFirst({ where: { cacheKey }, orderBy: { createdAt: "desc" } });

  let verdict: ShotVerdict & { clip?: ClipResult };
  if (cached) {
    const criteria = cached.criteria as unknown as ShotVerdict["criteria"] & { clip?: ClipResult; checks?: ShotVerdict["checks"]; identityDrift?: ShotVerdict["identityDrift"] };
    verdict = {
      score: cached.score, sameFace: cached.sameFace, outfitMatches: cached.outfitMatches, settingConsistent: cached.settingConsistent, reason: cached.reason,
      medium: (cached.medium ?? "photograph") as ShotVerdict["medium"], criteria,
      people: 1, samePersonRepeated: false, // not stored for clips; the keyframe gate checks them
      model: cached.judgeModel ?? undefined,
      ...(criteria?.clip ? { clip: criteria.clip } : {}),
      ...(criteria?.checks ? { checks: criteria.checks } : {}),
      ...(criteria?.identityDrift ? { identityDrift: criteria.identityDrift } : {}),
    };
  } else {
    const p = (n: { params: unknown }) => n.params as Record<string, string>;
    const input = clipJudgeInput({
      frames,
      keyframe: { params: p(refs.keyframe) },
      sheets: refs.characters.map((c, i) => ({ params: p(c), image: refImages[i]! })),
      ...(refs.location ? { location: { params: p(refs.location), image: refImages[refs.characters.length]! } } : {}),
      otherShots,
      projectId: args.projectId,
    });
    verdict = video ? (await judgeClipWithVideo(deps.llm, input, args.video, await videoMetaOf(deps, args.video, args.videoNodeId))).verdict : await judgeShot(deps.llm, input);
  }

  // programmatic first/last-frame check against the keyframe (free, no LLM)
  if (refs.keyframe.outputKey) {
    const sim = await keyframeSimilarity(args.video, await storage.get(refs.keyframe.outputKey)).catch(() => null);
    if (sim) verdict = { ...applyKeyframeCheck(verdict, sim), ...(verdict.clip ? { clip: verdict.clip } : {}) };
  }
  // near-still check (Shayan 2026-11-23): free (ffmpeg + CPU), not part of the judge cache; fail only when the shot plans motion
  const node = await prisma.node.findUnique({ where: { id: args.videoNodeId }, select: { params: true, planKey: true } });
  const motion = await clipMotion(args.video).then((m) => nearStillRule(m, (node?.params ?? {}) as MotionPlanParams)).catch(() => null);
  // item 1: the motion judge (free; never blocks a clip: an error is null)
  const motionJudge = await judgeClipMotion(args.video, { ...((node?.params ?? {}) as MotionJudgePlan), shotId: node?.planKey ?? args.videoNodeId }).catch(() => null);
  // gap #6: the hit check around the measured contact (free judge chain; never throws, never blocks)
  const contact = await checkClipContact(deps.llm, args.video, (node?.params ?? {}) as ContactShotPlan, motionJudge?.contact, { projectId: args.projectId });
  // gap #17: the planned impossible event, frames before / after its moment (free judge chain; never throws, never blocks)
  const surreal = await checkClipSurreal(deps.llm, args.video, (node?.params ?? {}) as SurrealShotPlan, { projectId: args.projectId });
  return { verdict, cacheKey, framesKeys, cached: !!cached, judgedBy: judgedBy(verdict.model), motion, motionJudge, ...(contact ? { contact } : {}), ...(surreal ? { surreal } : {}) };
}

/** VIDEO_JUDGE: the clip's length and sound (ffprobe) and its planned camera move, for the video call. */
async function videoMetaOf(deps: Deps, video: Buffer, nodeId: string) {
  const [probe, node] = await Promise.all([probeVideo(video), deps.prisma.node.findUnique({ where: { id: nodeId }, select: { params: true } })]);
  const params = (node?.params ?? {}) as { cameraMove?: string; spec?: { move?: string } };
  const cameraMove = params.spec?.move ?? params.cameraMove;
  return { durationSec: probe.duration, audio: probe.audio, ...(cameraMove ? { cameraMove } : {}) };
}

/** The ContinuityResult row of one clip check (the verdict, which model judged it, which prompt versions). */
export function clipResultData(nodeId: string, jobId: string, c: ClipCheck) {
  return { nodeId, jobId, cacheKey: c.cacheKey, framesKeys: c.framesKeys, ...stored(c.verdict), judgeVersion: CLIP_JUDGE_VERSION };
}

/** What a job record keeps about a clip check (item 8): who judged, with which prompts, on which frames. */
export function clipJudgeRecord(c: ClipCheck) {
  return {
    judgedBy: c.judgedBy, judgeModel: c.verdict.model ?? null, judgeVersion: CLIP_JUDGE_VERSION, frames: CLIP_FRAMES, cached: c.cached,
    score: c.verdict.score, reason: c.verdict.reason, ...(c.verdict.clip ? { clipProblems: c.verdict.clip.hard } : {}),
    // VIDEO_JUDGE=1: the whole clip was judged; its timestamped faults (absent on frame-judged clips)
    ...(c.verdict.clip?.faults ? { clipJudge: VIDEO_JUDGE_VERSION, videoFaults: c.verdict.clip.faults } : {}),
    // near-still: fail -> counted by takeCheckOf (retake); flag only -> recorded here
    ...(c.motion ? { motion: c.motion } : {}),
    // item 1: the motion judge, next to the near-still record
    ...(c.motionJudge ? { motionJudge: c.motionJudge } : {}),
    // gap #6: the hit check (verdict, or why there is none)
    ...(c.contact ? { contact: c.contact } : {}),
    // gap #17: the surreal-event check (verdicts, or why there are none)
    ...(c.surreal ? { surreal: c.surreal } : {}),
  };
}

/**
 * B4: the five things best-of-2 compares, from one clip check (true = fine): motion (not near-still), artifacts (anatomy
 * yes, no body problem over time), identity (no drift from the character sheet, identity not "no"), start state (the
 * clip starts on its keyframe: first-frame match), action (the planned action). Pure.
 */
export function takeAxes(c: Pick<ClipCheck, "verdict" | "motion">): TakeAxes {
  const v = c.verdict;
  const first = (v.criteria as { firstFrame?: number } | undefined)?.firstFrame;
  return {
    motion: !c.motion?.fail && !c.motion?.flag,
    artifacts: v.checks?.anatomy?.answer !== "no" && !(v.clip?.hard.length),
    identity: v.checks?.identity?.answer !== "no" && !(v.identityDrift ?? []).some((d) => d.drift !== "none"),
    startState: first === undefined || first >= FIRST_FRAME_MIN,
    action: v.checks?.action?.answer !== "no",
  };
}

/** What the CLIP_RETAKE rule needs from a clip check. */
export function takeCheckOf(c: Pick<ClipCheck, "verdict" | "motion" | "motionJudge" | "contact" | "surreal" | "judgedBy">): TakeCheck {
  const v = c.verdict;
  const clipHard = v.clip?.hard.length ?? 0;
  const still = c.motion?.fail ? 1 : 0; // near-still while the shot plans a camera move or an action: one more hard problem
  const failed = clipFailed(v) || !!still;
  const missedHit = contactSoftProblem(c.contact) ? 1 : 0; // gap #6: a hit that did not land is one soft problem (never fails the clip)
  const missedEvent = surrealSoftProblem(c.surreal) ? 1 : 0; // gap #17: a planned impossible event that did not happen: one soft problem
  const reason = still && !clipFailed(v) ? c.motion!.reason! : v.reason;
  return {
    failed, score: still ? "red" : v.score, hard: clipHard + (v.score === "red" && clipHard === 0 ? 1 : 0) + still, soft: (v.clip?.soft.length ?? 0) + (c.motion?.flag ? 1 : 0) + missedHit + missedEvent, reason, judgedBy: c.judgedBy,
    axes: takeAxes(c),
    ...(c.motion ? { flowMean: c.motion.flowMean, ...(c.motion.nearStill ? { nearStill: c.motion.fail ? "fail" as const : "flag" as const } : {}) } : {}),
    // item 1: best-of-2 tie-break (betterTake) and the clipTakes record
    ...(c.motionJudge ? { motion: { score: c.motionJudge.score, energy: c.motionJudge.energy, slowMo: c.motionJudge.slowMo, camera: c.motionJudge.camera.measured, cameraFits: c.motionJudge.camera.fits, ...(c.motionJudge.contact ? { contactStrength: c.motionJudge.contact.strength } : {}) } } : {}),
    // VIDEO_JUDGE=1: the timestamped faults, for the prompt rewriter (PROMPT_RETAKE) and the clipTakes record
    ...(v.clip?.faults ? { faults: v.clip.faults } : {}),
    // gap #6: the hit verdict in the clipTakes record
    ...(c.contact?.verdict ? { contact: { landed: c.contact.verdict.landed, ...(c.contact.verdict.problem ? { problem: c.contact.verdict.problem } : {}), reason: c.contact.verdict.reason } } : {}),
  };
}

/** The continuity job: check the node's current clip, store the verdict, publish the badge. */
export async function processContinuity(deps: Deps, jobId: string): Promise<ShotVerdict | null> {
  const { prisma, storage } = deps;
  const job = await prisma.job.findUnique({ where: { id: jobId }, include: { node: true } });
  if (!job || job.status === "succeeded" || job.status === "failed") return null;
  const log = deps.logger.child({ jobId, nodeId: job.nodeId, projectId: job.projectId });
  if (!job.node.outputKey) throw new Error("shot video has no output to check");

  await prisma.job.update({ where: { id: jobId }, data: { status: "running", startedAt: job.startedAt ?? new Date(), attempts: { increment: 1 } } });

  const check = await checkClip(deps, { projectId: job.projectId, videoNodeId: job.nodeId, video: await storage.get(job.node.outputKey), jobId });
  const { verdict } = check;
  if (check.cached) log.info({ cacheKey: check.cacheKey, judgedBy: check.judgedBy }, "continuity cache hit, no LLM call");

  await prisma.$transaction([
    prisma.continuityResult.create({ data: clipResultData(job.nodeId, jobId, check) }),
    // item 8: the job record says which model judged the clip
    prisma.job.update({ where: { id: jobId }, data: { status: "succeeded", finishedAt: new Date(), costActual: 0, error: null, request: clipJudgeRecord(check) as never } }),
  ]);
  log.info({ score: verdict.score, sameFace: verdict.sameFace, cached: check.cached, judgedBy: check.judgedBy, judgeVersion: CLIP_JUDGE_VERSION, clipProblems: verdict.clip?.hard ?? [] }, `continuity checked (judged by ${check.judgedBy})`);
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
export function stored(v: ShotVerdict & { clip?: ClipResult }) {
  // only real ContinuityResult columns go to Prisma (an ALLOW list): every other verdict field (checks, accessories,
  // objects, the clip check, identity drift, bodies, animals, anything a later judge adds) lives in the criteria JSON.
  // A deny list broke twice: "Unknown argument `accessories`" (Ridge at Dawn, 2026-11-21) and `animals` (2026-11-26).
  const { score, sameFace, outfitMatches, settingConsistent, reason, medium, criteria, model, people: _p, samePersonRepeated: _s, interior: _i, shotMatch: _m, ...extra } = v as typeof v & Record<string, unknown>;
  const kept = Object.fromEntries(Object.entries(extra).filter(([, x]) => x !== undefined));
  return { score, sameFace, outfitMatches, settingConsistent, reason, ...(medium !== undefined ? { medium } : {}), criteria: { ...(criteria as object | undefined), ...kept } as never, judgeModel: model ?? null };
}
