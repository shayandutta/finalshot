import { ConflictException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, OnModuleDestroy, Optional, UnprocessableEntityException } from "@nestjs/common";
import { enqueueContinuityJob, holdCredits, InsufficientCreditsError, lockProject, projectHashes, Prisma, releaseCredits, type Node } from "@frameloop/db";
import { ProviderRegistry } from "@frameloop/providers";
import { altClipUsd, falStillUsd, CANCELLED_BY_USER, canApproveKeyframe, clipTakes, retakeBlockReason, estimateCredits, imageSizeFor, keyframeApproved, keyframeGateReason, lipSyncEstimateUsd, parentsOf, QUEUES, RETIRED_VIDEO_MODELS, retiredVideoModel, round4, videoSizeFor, topoOrder, type CostPreview, type GenerationProgress, type NodeType } from "@frameloop/shared";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { randomInt, randomUUID } from "node:crypto";
import { assertBudget, spendSoFar } from "./budget";
import { shotApprovals } from "./approval";
import { recomputeStatuses } from "../graph/stale";
import { videoModelFor } from "../graph/defaults";
import { findRedShots } from "../fix/redShots";
import { env } from "../env";
import { PrismaService } from "../prisma.service";
import { IN_FLIGHT, planNode } from "./plan";
import { groupJobEstimate, type GroupEstimate } from "./multiShotEstimate";
import { chainedFollowers, followerTakeFrom, type RechainRecord } from "./chainFollowers";
import { PipelineService } from "../pipeline/pipeline.service";
import { etaMinutes, familyOf } from "../quickstart/estimate";
import { actionPrice, etaFromHistory, generateSelection, PREVIEW_ROLLBACK, type StartedNode } from "./preview";

type Tx = Prisma.TransactionClient;
const ACTIVE = { in: [...IN_FLIGHT] };

/**
 * Creates generation jobs (SPEC §5.7). For each job, in ONE transaction:
 * job row + outbox row + credit hold. Either all three exist or none do.
 * The worker's outbox relay picks the outbox row up and enqueues it.
 */
@Injectable()
export class JobsService implements OnModuleDestroy {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ProviderRegistry,
    @Optional() private readonly pipeline?: PipelineService, // records pipeline runs (Milestone 15)
  ) {}

  /** BullMQ queues, opened only when "Cancel film" needs them (tests never touch Redis). */
  private queues?: { redis: Redis; byName: Map<string, Queue> };
  private queue(name: string): Queue {
    this.queues ??= { redis: new Redis(env.REDIS_URL, { maxRetriesPerRequest: null }), byName: new Map() };
    let q = this.queues.byName.get(name);
    if (!q) { q = new Queue(name, { connection: this.queues.redis }); this.queues.byName.set(name, q); }
    return q;
  }
  async onModuleDestroy() {
    if (!this.queues) return;
    for (const q of this.queues.byName.values()) await q.close().catch(() => undefined);
    this.queues.redis.disconnect();
  }

  /** POST /nodes/:id/generate. Same Idempotency-Key -> same job, never a second one. */
  async generateNode(userId: string, nodeId: string, key: string) {
    const node = await this.prisma.db.node.findFirst({ where: { id: nodeId, project: { userId } } });
    if (!node) throw new NotFoundException(`node ${nodeId} not found`);

    return withIdempotency(() =>
      this.prisma.db.$transaction(async (tx) => {
        await lockProject(tx, node.projectId);
        // checked after the lock: a concurrent request with the same key has committed by now
        const replay = await tx.job.findUnique({ where: { idempotencyKey: key } });
        if (replay) {
          if (replay.nodeId !== nodeId) throw new ConflictException("Idempotency-Key was already used for another node");
          return { jobId: replay.id, reused: false };
        }
        const { nodes, edges, hashes } = await projectHashes(tx, node.projectId);
        const fresh = nodes.find((n) => n.id === nodeId)!;
        const parents = edges.filter((e) => e.toNodeId === nodeId).map((e) => nodes.find((n) => n.id === e.fromNodeId)!);
        const active = await tx.job.findFirst({ where: { nodeId, kind: { in: ["generation", "assembly"] }, status: ACTIVE } });

        const plan = planNode({ node: fresh, hash: hashes.get(nodeId)!, parents, activeJobId: active?.id });
        if (plan.kind === "blocked") throw new UnprocessableEntityException(plan.reason);
        if (plan.kind === "active") return { jobId: plan.jobId, reused: false };
        if (plan.kind === "reuse") {
          if (fresh.status !== "succeeded") await tx.node.update({ where: { id: nodeId }, data: { status: "succeeded" } });
          return { jobId: null, reused: true };
        }
        const { jobId } = await this.createJob(tx, userId, fresh, hashes.get(nodeId)!, key);
        // Leftovers L1 (GAPS #2): a new take of a shot video re-makes the next shot that continued from its old take
        const rechained = fresh.type === "shot_video" && fresh.outputKey ? await this.rechainFollowers(tx, userId, node.projectId, key, [fresh], new Set([nodeId]), "regenerate") : undefined;
        return { jobId, reused: false, ...(rechained?.jobIds.length || rechained?.skipped.length ? { rechained } : {}) };
      }),
    );
  }

  /**
   * POST /projects/:id/regenerate-stale. scope "stale" = only stale nodes;
   * "all" = everything not up to date (idle, stale, failed). Jobs are created in
   * topological order; children of nodes in this batch wait in the worker until
   * their parents finish. Each job's key is `<Idempotency-Key>:<nodeId>`.
   */
  /** scope "images": references + keyframes only, no videos or film (golden --keyframes-only, dev). */
  async generateProject(userId: string, projectId: string, key: string, scope: "stale" | "all" | "images") {
    const project = await this.prisma.db.project.findFirst({ where: { id: projectId, userId } });
    if (!project) throw new NotFoundException("project not found");
    await this.pipeline?.ensureRun(projectId);

    return withIdempotency(() =>
      this.prisma.db.$transaction(async (tx) => {
        await lockProject(tx, projectId);
        // checked after the lock: a concurrent request with the same key has committed by now
        const replay = await tx.job.findMany({ where: { idempotencyKey: { startsWith: `${key}:` } } });
        if (replay.length > 0) return { jobIds: replay.map((j) => j.id), skipped: [], estimatedCredits: sum(replay) };

        return this.createJobsIn(tx, userId, projectId, key, generateSelection(scope), scope === "images" ? undefined : "regenerate");
      }),
    );
  }

  /**
   * Create jobs (in topological order) for every node that `include` selects,
   * inside the caller's transaction (project lock already held). Used by
   * regenerate-stale and by "fix drifted shots". A final film in the batch
   * waits in the worker until its shot videos are done. Job keys are `<key>:<nodeId>`.
   * `rechain` (Leftovers L1, GAPS #2): a shot video that gets a new take here re-makes the shot videos whose current
   * take continued from its old take's last frame (recorded; see rechainFollowers).
   */
  async createJobsIn(tx: Tx, userId: string, projectId: string, key: string, include: (node: Node) => boolean, rechain?: RechainRecord["after"], opts: { dry?: boolean } = {}) {
    const swaps = await retireVideoModels(tx, projectId, opts.dry);
    const swapInfo = swaps.size ? { modelSwaps: [...swaps.entries()].map(([nodeId, sw]) => ({ nodeId, ...sw })) } : {};
    const { nodes, dagEdges, hashes } = await projectHashes(tx, projectId);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const parentIds = parentsOf(dagEdges);
    const willBeDone = new Set<string>();
    // gap #10 job estimate: the nodes this batch selects (a grouped shot whose first shot is among them is a $0 member)
    const batch: ReadonlySet<string> = new Set(nodes.filter(include).map((n) => n.id));
    const jobIds: string[] = [];
    const skipped: { nodeId: string; reason: string }[] = [];
    let estimatedCredits = 0, estimatedUsd = 0;
    const started: StartedNode[] = [];

    for (const id of topoOrder(nodes.map((n) => n.id), dagEdges)) {
      const node = byId.get(id)!;
      if (!include(node)) continue;
      const parents = (parentIds.get(id) ?? []).map((p) => byId.get(p)!);
      const plan = planNode({ node, hash: hashes.get(id)!, parents, parentsWillBeDone: willBeDone });
      if (plan.kind === "blocked") {
        skipped.push({ nodeId: id, reason: plan.reason });
        continue;
      }
      if (plan.kind !== "run") continue;
      const job = await this.createJob(tx, userId, node, hashes.get(id)!, `${key}:${id}`, swaps.get(id) ? { modelSwap: swaps.get(id) } : undefined, batch, opts.dry);
      estimatedCredits += job.estimate;
      estimatedUsd += job.estimateUsd;
      started.push({ type: node.type, modelId: node.modelId });
      jobIds.push(job.jobId);
      willBeDone.add(id);
    }
    const remade = rechain ? [...willBeDone].map((id) => byId.get(id)!).filter((n) => n.type === "shot_video" && !!n.outputKey) : [];
    if (!remade.length) return { jobIds, skipped, estimatedCredits, estimatedUsd: round4(estimatedUsd), started, ...swapInfo };
    const rechained = await this.rechainFollowers(tx, userId, projectId, key, remade, willBeDone, rechain!, opts.dry);
    return { ...swapInfo, jobIds: [...jobIds, ...rechained.jobIds], skipped: [...skipped, ...rechained.skipped], estimatedCredits: estimatedCredits + rechained.estimatedCredits, estimatedUsd: round4(estimatedUsd + rechained.estimatedUsd), started: [...started, ...rechained.started], ...(rechained.jobIds.length || rechained.skipped.length ? { rechained } : {}) };
  }

  /**
   * Leftovers L1 (GAPS #2): `roots` get a new take, so a shot video whose CURRENT take continued from a root's (old) take
   * (job.request.chainedFrame.fromNodeId) is made again too, never kept on a frame from a take that is no longer used.
   * The new job keeps the node's seed and hash; the worker's chainedFrame waits while the root is being made, then uses
   * its new take's last frame. Recorded on the job (request.rechain). Followers of a re-made follower are re-made too.
   * `skip`: nodes already getting a job in this batch. A follower already being made, or whose keyframe is not approved,
   * is not queued and is listed in `skipped` with why (said, never silent).
   */
  private async rechainFollowers(tx: Tx, userId: string, projectId: string, key: string, roots: Node[], skip: ReadonlySet<string>, after: RechainRecord["after"], dry = false) {
    const { hashes } = await projectHashes(tx, projectId);
    const done = new Set(skip);
    const out = { jobIds: [] as string[], skipped: [] as { nodeId: string; reason: string }[], estimatedCredits: 0, estimatedUsd: 0, started: [] as StartedNode[], followers: [] as { nodeId: string; shotId: string | null; jobId: string; ofShotId: string | null; staleFromJobId?: string }[] };
    const queue = [...roots];
    while (queue.length) {
      const root = queue.shift()!;
      for (const f of await chainedFollowers(tx, projectId, root.id)) {
        if (done.has(f.node.id)) continue;
        done.add(f.node.id);
        const why = `continues shot ${root.planKey ?? root.id}, which gets a new take`;
        if (await tx.job.findFirst({ where: { nodeId: f.node.id, status: ACTIVE } })) {
          out.skipped.push({ nodeId: f.node.id, reason: `${why}: it is being made right now (it uses the take that is current when it starts)` });
          continue;
        }
        const into = await tx.edge.findMany({ where: { toNodeId: f.node.id }, include: { from: true } });
        const gate = keyframeGateReason(f.node.type, into.map((e) => e.from));
        if (gate) { out.skipped.push({ nodeId: f.node.id, reason: `${why}, but it can't be re-made now (${gate}): its clip still starts from the old take's frame` }); continue; }
        const rechain: RechainRecord = { after, ofShotId: root.planKey, ofNodeId: root.id, ...(f.chain.fromJobId ? { staleFromJobId: f.chain.fromJobId } : {}), reason: `${why}; this clip continued from the old take's last frame` };
        const job = await this.createJob(tx, userId, f.node, hashes.get(f.node.id)!, `${key}:rechain:${f.node.id}`, { rechain }, undefined, dry);
        out.jobIds.push(job.jobId);
        out.estimatedCredits += job.estimate;
        out.estimatedUsd += job.estimateUsd;
        out.started.push({ type: f.node.type, modelId: f.node.modelId });
        out.followers.push({ nodeId: f.node.id, shotId: f.node.planKey, jobId: job.jobId, ofShotId: root.planKey, ...(f.chain.fromJobId ? { staleFromJobId: f.chain.fromJobId } : {}) });
        queue.push(f.node);
      }
    }
    return out;
  }

  /** POST /nodes/:id/continuity: re-check a finished shot video. Same frames -> cached verdict, no LLM call. */
  async checkContinuity(userId: string, nodeId: string, key: string) {
    const node = await this.prisma.db.node.findFirst({ where: { id: nodeId, project: { userId } } });
    if (!node) throw new NotFoundException(`node ${nodeId} not found`);
    if (node.type !== "shot_video") throw new UnprocessableEntityException("continuity checks run on shot videos");
    if (!node.outputKey || !node.outputHash) throw new UnprocessableEntityException("generate this shot video first");

    const jobId = await this.prisma.db.$transaction(async (tx) => {
      const active = await tx.job.findFirst({ where: { nodeId, kind: "continuity", status: ACTIVE } });
      if (active) return active.id;
      return enqueueContinuityJob(tx, {
        projectId: node.projectId, nodeId, inputHash: node.outputHash!, provider: env.LLM_PROVIDER, idempotencyKey: `continuity:${key}`,
      });
    });
    return { jobId };
  }

  /** Credits + $ estimate for one generation of this node (optionally on another model). Assembly is free. */
  async estimate(tx: Tx, node: Node, modelId = node.modelId, opts: { batch?: ReadonlySet<string> } = {}): Promise<{ credits: number; usd: number; group?: GroupEstimate }> {
    const params = node.params as Record<string, unknown>;
    if (node.type === "final_film") return { credits: estimateCredits("final_film", params), usd: 0 };
    if (modelId === UPLOAD_MODEL) return { credits: 0, usd: 0 }; // the user's own photo, copied
    const adapter = this.registry.get(modelId);
    const project = await tx.project.findUnique({ where: { id: node.projectId }, select: { aspect: true, videoModelId: true } });
    const size = adapter.capabilities.kind === "video" ? videoSizeFor(project?.aspect, node.modelId) : imageSizeFor(project?.aspect, node.type);
    const refCount = await tx.edge.count({ where: { toNodeId: node.id } }); // keyframes: sheets + location go in as input images
    // cheap setup (2026-11-29): an H3 / mix film's stills are made on fal (the worker's falImageRoute): priced at fal's rate,
    // so FILM_BUDGET_USD and the cost preview count them
    const falStill = falStillUsd(node.type, project?.videoModelId, refCount, { PROVIDER_MODE: env.PROVIDER_MODE, FAL_KEY: env.FAL_KEY, FAL_KEYFRAMES: process.env.FAL_KEYFRAMES, FAL_IMAGE_MODEL: process.env.FAL_IMAGE_MODEL });
    if (falStill !== undefined) return { credits: estimateCredits(node.type as NodeType, params), usd: falStill };
    const input = {
      nodeType: node.type as NodeType, params, prompt: "", seed: node.seed, width: size.width, height: size.height,
      refImages: Array.from({ length: refCount }, () => Buffer.alloc(0)),
      durationSec: typeof params.durationSec === "number" ? params.durationSec : undefined,
    };
    // lip-sync stream: a speaking shot's clip is lip-synced on fal after it is made (counted in the film budget)
    const lipSync = node.type === "shot_video" && params.speech && env.FAL_KEY ? lipSyncEstimateUsd(Math.max(Number(params.durationSec ?? 5), 2)) : 0;
    // gaps #19 / #20: a world-edit / performance shot costs its edit, or the generated clip when it falls back: the larger
    const alt = node.type === "shot_video" && env.FAL_KEY ? altClipUsd(params) : 0;
    // Leftovers L1 (gap #10, MULTI_SHOT=1): a grouped shot is priced as its share of ONE group call (the call's job: the
    // whole group; a member whose first shot is being made: $0), so FILM_BUDGET_USD counts a group once
    const group = modelId === node.modelId ? await groupJobEstimate(tx, this.registry, node, size, { batch: opts.batch }) : undefined;
    const clipUsd = group ? group.usd : adapter.estimateUsd?.(input) ?? 0;
    return { credits: adapter.estimateCost(input), usd: round4(Math.max(clipUsd, alt) + lipSync), ...(group ? { group } : {}) };
  }

  /** The model "final" tier videos use: Seedance Standard 720p when paid, else the node's own model. */
  private finalModel(node: Node): string {
    if (node.modelId === "still:ffmpeg") return node.modelId; // ambient shots stay living stills
    if (node.modelId === `fal:${env.SEEDANCE_DRAFT_MODEL}`) return `fal:${env.SEEDANCE_FINAL_MODEL}`; // Fast 480p draft -> 720p
    return env.PROVIDER_MODE === "paid" && !node.modelId.startsWith("fal:") ? `fal:${env.SEEDANCE_FINAL_MODEL}` : node.modelId;
  }

  /**
   * POST /projects/:id/rerender-final: approved shots only, at the final tier
   * (keyframes are reused, so each shot keeps its exact first frame), then the
   * usual continuity check per clip and a film assembled from those shots only.
   */
  async rerenderFinal(userId: string, projectId: string, key: string) {
    const project = await this.prisma.db.project.findFirst({ where: { id: projectId, userId } });
    if (!project) throw new NotFoundException("project not found");
    await this.pipeline?.ensureRun(projectId);

    return withIdempotency(() =>
      this.prisma.db.$transaction(async (tx) => {
        await lockProject(tx, projectId);
        const replay = await tx.job.findMany({ where: { idempotencyKey: { startsWith: `${key}:` } } });
        if (replay.length > 0) return { jobIds: replay.map((j) => j.id), skipped: [], estimatedCredits: sum(replay) };

        const approved = [...(await shotApprovals(tx, projectId)).values()].filter((s) => s.approved).map((s) => s.video);
        if (approved.length === 0) throw new UnprocessableEntityException("approve at least one finished shot first");
        for (const v of approved) {
          // tier is part of the params, so the content hash changes and only these shots go stale
          await tx.node.update({ where: { id: v.id }, data: { modelId: this.finalModel(v), params: { ...(v.params as object), tier: "final" } } });
        }
        const film = await tx.node.findFirst({ where: { projectId, type: "final_film" } });
        if (film) {
          const order = ((film.params as { shotOrder?: string[] }).shotOrder ?? []).filter((id) => approved.some((v) => v.id === id));
          const shotOrder = [...order, ...approved.map((v) => v.id).filter((id) => !order.includes(id))];
          await tx.node.update({ where: { id: film.id }, data: { params: { ...(film.params as object), shotOrder, onlyOrdered: true } } });
        }
        await tx.project.update({ where: { id: projectId }, data: { videoTier: "final" } });
        await recomputeStatuses(tx, projectId);

        const ids = new Set([...approved.map((v) => v.id), ...(film ? [film.id] : [])]);
        return this.createJobsIn(tx, userId, projectId, key, (n) => ids.has(n.id) && n.status !== "succeeded");
      }),
    );
  }

  /** PATCH /nodes/:id/approval. Not part of the content hash: nothing goes stale. */
  async setApproval(userId: string, nodeId: string, approved: boolean | null) {
    const node = await this.prisma.db.node.findFirst({ where: { id: nodeId, project: { userId } } });
    if (!node) throw new NotFoundException(`node ${nodeId} not found`);
    // Part D storyboard: a keyframe's yes is what lets its shot be animated
    if (node.type === "shot_keyframe") {
      if (approved === true && !canApproveKeyframe(node)) throw new UnprocessableEntityException("this keyframe has no current image to approve; redo it first");
      const updated = await this.prisma.db.node.update({ where: { id: nodeId }, data: { approved } });
      return { nodeId, approved: updated.approved, effective: keyframeApproved(updated) };
    }
    if (node.type !== "shot_video") throw new UnprocessableEntityException("only shot keyframes and shot videos can be approved");
    const updated = await this.prisma.db.node.update({ where: { id: nodeId }, data: { approved } });
    const state = (await shotApprovals(this.prisma.db, node.projectId)).get(nodeId)!;
    return { nodeId, approved: updated.approved, effective: state.approved };
  }

  /**
   * POST /projects/:id/keyframes/approve-all (storyboard "Approve all"): every keyframe that could be approved one by
   * one (a current image, not yet approved) is approved in one request. Approval only: no job is created, so no
   * video starts; Animate stays the only path to video. Keyframes still being made / stale / failed are skipped.
   */
  async approveAllKeyframes(userId: string, projectId: string) {
    const project = await this.prisma.db.project.findFirst({ where: { id: projectId, userId }, select: { id: true } });
    if (!project) throw new NotFoundException(`project ${projectId} not found`);
    const keyframes = await this.prisma.db.node.findMany({ where: { projectId, type: "shot_keyframe" }, select: { id: true, type: true, status: true, outputKey: true, approved: true } });
    const pending = keyframes.filter((n) => n.approved !== true);
    const ready = pending.filter((n) => canApproveKeyframe(n)).map((n) => n.id);
    if (ready.length) await this.prisma.db.node.updateMany({ where: { id: { in: ready }, projectId, type: "shot_keyframe" }, data: { approved: true } });
    return { approved: ready, skipped: pending.filter((n) => !ready.includes(n.id)).map((n) => n.id) };
  }

  /**
   * POST /nodes/:id/redo (Part D storyboard): a new take of ONE keyframe (new seed, approval cleared), after any
   * field edits the user saved. Its references that are not made yet (an added location's plate) are made first.
   * Nothing else is regenerated; its video waits for the new image's approval.
   */
  async redoKeyframe(userId: string, nodeId: string, key: string) {
    const node = await this.prisma.db.node.findFirst({ where: { id: nodeId, project: { userId } } });
    if (!node) throw new NotFoundException(`node ${nodeId} not found`);
    if (node.type !== "shot_keyframe") throw new UnprocessableEntityException("only shot keyframes can be redone here");
    await this.pipeline?.ensureRun(node.projectId);
    return withIdempotency(() =>
      this.prisma.db.$transaction(async (tx) => {
        await lockProject(tx, node.projectId);
        const replay = await tx.job.findMany({ where: { idempotencyKey: { startsWith: `${key}:` } } });
        if (replay.length > 0) return { jobIds: replay.map((j) => j.id), skipped: [], estimatedCredits: sum(replay) };
        if (await tx.job.findFirst({ where: { nodeId, kind: "generation", status: ACTIVE } })) throw new ConflictException("this keyframe is still being made");
        await tx.node.update({ where: { id: nodeId }, data: { seed: randomInt(1, 2_147_483_647), approved: null } });
        await recomputeStatuses(tx, node.projectId);
        const refs = new Set((await tx.edge.findMany({ where: { toNodeId: nodeId, from: { type: { in: ["character_sheet", "location_ref"] } } } })).map((e) => e.fromNodeId));
        return this.createJobsIn(tx, userId, node.projectId, key, (n) => n.id === nodeId || (refs.has(n.id) && ["idle", "stale", "failed"].includes(n.status)));
      }),
    );
  }

  /** What "Retake clip" needs to know about a shot video, read inside the caller's transaction (or the db). */
  private async retakeState(tx: Tx, node: Node) {
    const [film, feeds, active] = await Promise.all([
      tx.node.findFirst({ where: { projectId: node.projectId, type: "final_film" } }),
      tx.edge.count({ where: { fromNodeId: node.id, to: { type: "shot_keyframe" } } }),
      tx.job.findFirst({ where: { nodeId: node.id, status: ACTIVE } }),
    ]);
    const blocked = retakeBlockReason({
      videoType: node.type, videoStatus: node.status, hasOutput: !!node.outputKey, filmExists: !!film?.outputKey,
      inFlight: !!active || (IN_FLIGHT as readonly string[]).includes(node.status), feedsKeyframe: feeds > 0,
    });
    return { film, blocked, active };
  }

  /** GET /nodes/:id/takes: a shot video's finished takes (newest first), whether it can be retaken, and the estimate. */
  async clipTakes(userId: string, nodeId: string) {
    const db = this.prisma.db;
    const node = await db.node.findFirst({ where: { id: nodeId, project: { userId } } });
    if (!node) throw new NotFoundException(`node ${nodeId} not found`);
    if (node.type !== "shot_video") throw new UnprocessableEntityException("only shot videos have takes");
    const [jobs, state] = await Promise.all([
      db.job.findMany({ where: { nodeId, kind: "generation", status: "succeeded", outputKey: { not: null } }, select: { id: true, status: true, outputKey: true, request: true, finishedAt: true }, orderBy: { finishedAt: "desc" }, take: 8 }),
      this.retakeState(db as unknown as Tx, node),
    ]);
    const clip = await this.estimate(db as unknown as Tx, node);
    // Leftovers L1 (GAPS #2): a retake also re-makes the next shot(s) that continued from this shot's current take
    const followers = await chainedFollowers(db as unknown as Tx, node.projectId, nodeId);
    const follow = await Promise.all(followers.map(async (f) => ({ nodeId: f.node.id, shotId: f.node.planKey, usd: round4((await this.estimate(db as unknown as Tx, f.node)).usd) })));
    return {
      nodeId, takes: clipTakes(node, jobs), outputKeys: Object.fromEntries(jobs.map((j) => [j.id, j.outputKey!])),
      canRetake: state.blocked === null, blocked: state.blocked, filmStale: state.film?.status === "stale",
      // re-finishing is an ffmpeg assembly + the Modal CPU finisher: no $ estimate exists for it (NOT MEASURED)
      estimate: { clipUsd: round4(clip.usd), clipCredits: clip.credits, ...(follow.length ? { followersUsd: round4(follow.reduce((t, x) => t + x.usd, 0)) } : {}) },
      ...(follow.length ? { chainedFollowers: follow } : {}),
    };
  }

  /**
   * POST /nodes/:id/retake ("Retake clip", storyboard, after the film exists): a new take of ONE shot video. The
   * approved keyframe stays; the video gets a new seed and the optional note (appended to the Wan prompt). Only this
   * clip is queued; the film waits until the user picks a take (pickTake).
   */
  async retakeClip(userId: string, nodeId: string, key: string, note?: string) {
    const node = await this.prisma.db.node.findFirst({ where: { id: nodeId, project: { userId } } });
    if (!node) throw new NotFoundException(`node ${nodeId} not found`);
    await this.pipeline?.ensureRun(node.projectId);
    return withIdempotency(() =>
      this.prisma.db.$transaction(async (tx) => {
        await lockProject(tx, node.projectId);
        const replay = await tx.job.findMany({ where: { idempotencyKey: { startsWith: `${key}:` } } });
        if (replay.length > 0) return { jobIds: replay.map((j) => j.id), skipped: [], estimatedCredits: sum(replay) };
        const fresh = await tx.node.findUniqueOrThrow({ where: { id: nodeId } });
        const { blocked, active } = await this.retakeState(tx, fresh);
        if (blocked) { if (active) throw new ConflictException(blocked); throw new UnprocessableEntityException(blocked); }
        const { retakeNote: _old, ...rest } = fresh.params as Record<string, unknown>;
        const params = note ? { ...rest, retakeNote: note } : rest;
        await tx.node.update({ where: { id: nodeId }, data: { seed: randomInt(1, 2_147_483_647), params: params as object } });
        await recomputeStatuses(tx, node.projectId);
        return this.createJobsIn(tx, userId, node.projectId, key, (n) => n.id === nodeId, "retake");
      }),
    );
  }

  /**
   * POST /nodes/:id/takes/:jobId/pick: the shot uses that take (its seed + note restored, so its output is current
   * again), and the film re-assembles + re-finishes from the stored clips. No other clip re-renders. Picking the take
   * the film was made from makes the film current again (nothing queued).
   */
  async pickTake(userId: string, nodeId: string, jobId: string, key: string) {
    const node = await this.prisma.db.node.findFirst({ where: { id: nodeId, project: { userId } } });
    if (!node) throw new NotFoundException(`node ${nodeId} not found`);
    if (node.type !== "shot_video") throw new UnprocessableEntityException("only shot videos have takes");
    await this.pipeline?.ensureRun(node.projectId);
    return withIdempotency(() =>
      this.prisma.db.$transaction(async (tx) => {
        await lockProject(tx, node.projectId);
        const replay = await tx.job.findMany({ where: { idempotencyKey: { startsWith: `${key}:` } } });
        if (replay.length > 0) return { picked: jobId, jobIds: replay.map((j) => j.id), filmQueued: true };
        if (await tx.job.findFirst({ where: { nodeId, status: ACTIVE } })) throw new ConflictException("a take of this shot is still being made");
        const take = await tx.job.findFirst({ where: { id: jobId, nodeId, kind: "generation", status: "succeeded", outputKey: { not: null } } });
        if (!take) throw new NotFoundException(`take ${jobId} not found`);
        const fresh = await tx.node.findUniqueOrThrow({ where: { id: nodeId } });
        const r = (take.request ?? {}) as { seed?: unknown; retakeNote?: unknown };
        const { retakeNote: _old, ...rest } = fresh.params as Record<string, unknown>;
        const params = typeof r.retakeNote === "string" && r.retakeNote ? { ...rest, retakeNote: r.retakeNote } : rest;
        await tx.node.update({
          where: { id: nodeId },
          data: { seed: typeof r.seed === "number" ? r.seed : fresh.seed, params: params as object, outputKey: take.outputKey, outputHash: take.inputHash, status: "stale" },
        });
        const { nodes } = await recomputeStatuses(tx, node.projectId);
        if (nodes.find((n) => n.id === nodeId)?.status !== "succeeded") {
          throw new UnprocessableEntityException("this take was made from an earlier version of the shot (it was edited since), so it can't be used as it is");
        }
        // Leftovers L1 (GAPS #2): the next shot(s) that continued from another take of this shot follow the pick
        const chained = await this.followPickedTake(tx, userId, node.projectId, key, fresh, jobId);
        const changed = chained.switched.length + chained.jobIds.length > 0;
        const extra = changed || chained.skipped.length ? { chained } : {};
        const film = nodes.find((n) => n.type === "final_film");
        if (!film) return { picked: jobId, jobIds: chained.jobIds, filmQueued: false, ...extra };
        if (film.status === "succeeded") {
          if (!changed) return { picked: jobId, jobIds: [], filmQueued: false, ...extra };
          // the film's recipe did not change, but a continuing shot's clip did: assemble it again (it waits for that clip)
          const { hashes } = await projectHashes(tx, node.projectId);
          const filmJob = await this.createJob(tx, userId, film, hashes.get(film.id)!, `${key}:${film.id}`);
          return { picked: jobId, jobIds: [...chained.jobIds, filmJob.jobId], filmQueued: true, ...extra };
        }
        const result = await this.createJobsIn(tx, userId, node.projectId, key, (n) => n.id === film.id);
        return { picked: jobId, jobIds: [...chained.jobIds, ...result.jobIds], filmQueued: result.jobIds.length > 0, skipped: [...chained.skipped, ...result.skipped], ...extra };
      }),
    );
  }

  /**
   * Leftovers L1 (GAPS #2) for "pick a take": a shot video whose current take continued from ANOTHER take of the picked
   * shot follows the pick: its own take that continued from the picked one (same version) is picked too ($0); else it is
   * made again from the picked take's last frame (recorded: request.rechain). The followers of a switched or re-made
   * shot follow in turn. A follower still being made blocks the pick (409: its frame may already be from another take).
   */
  private async followPickedTake(tx: Tx, userId: string, projectId: string, key: string, picked: Node, pickedJobId: string) {
    const { hashes } = await projectHashes(tx, projectId);
    const out = { switched: [] as { nodeId: string; shotId: string | null; toJobId: string }[], jobIds: [] as string[], remade: [] as { nodeId: string; shotId: string | null; jobId: string }[], skipped: [] as { nodeId: string; reason: string }[] };
    const seen = new Set<string>([picked.id]);
    const visit = async (root: Node, rootTakeId: string | null): Promise<void> => {
      for (const f of await chainedFollowers(tx, projectId, root.id)) {
        if (seen.has(f.node.id)) continue;
        seen.add(f.node.id);
        if (rootTakeId && f.chain.fromJobId === rootTakeId) continue; // already continues from the take now used
        if (await tx.job.findFirst({ where: { nodeId: f.node.id, status: ACTIVE } })) throw new ConflictException(`shot ${f.node.planKey ?? f.node.id} continues from this shot and is still being made; pick again when it is done`);
        const hash = hashes.get(f.node.id)!;
        const alt = rootTakeId ? await followerTakeFrom(tx, f.node, rootTakeId, hash) : undefined;
        if (alt) {
          await tx.node.update({ where: { id: f.node.id }, data: { outputKey: alt.outputKey, outputHash: hash, status: "succeeded" } });
          out.switched.push({ nodeId: f.node.id, shotId: f.node.planKey, toJobId: alt.id });
          await visit({ ...f.node, outputKey: alt.outputKey }, alt.id);
          continue;
        }
        const into = await tx.edge.findMany({ where: { toNodeId: f.node.id }, include: { from: true } });
        const gate = keyframeGateReason(f.node.type, into.map((e) => e.from));
        const why = `continues shot ${root.planKey ?? root.id}, whose take changed`;
        if (gate) { out.skipped.push({ nodeId: f.node.id, reason: `${why}, but it can't be re-made now (${gate}): its clip still starts from the other take's frame` }); continue; }
        const rechain: RechainRecord = { after: "pick", ofShotId: root.planKey, ofNodeId: root.id, ...(f.chain.fromJobId ? { staleFromJobId: f.chain.fromJobId } : {}), reason: `${why}; this clip continued from a take that is no longer used` };
        const job = await this.createJob(tx, userId, f.node, hash, `${key}:rechain:${f.node.id}`, { rechain });
        out.jobIds.push(job.jobId);
        out.remade.push({ nodeId: f.node.id, shotId: f.node.planKey, jobId: job.jobId });
        await visit(f.node, null);
      }
    };
    await visit(picked, pickedJobId);
    return out;
  }

  /**
   * POST /projects/:id/animate: "Animate approved shots", the ONLY path to video. Queues the video of every shot
   * whose keyframe is approved (current image), and the film once every shot in it is approved. With the
   * last-frame continuity option, a keyframe drawn from an animated shot's last frame is made too (it then waits
   * for its own approval).
   */
  async animateApproved(userId: string, projectId: string, key: string) {
    const project = await this.prisma.db.project.findFirst({ where: { id: projectId, userId } });
    if (!project) throw new NotFoundException("project not found");
    await this.pipeline?.ensureRun(projectId);
    return withIdempotency(() =>
      this.prisma.db.$transaction(async (tx) => {
        await lockProject(tx, projectId);
        const replay = await tx.job.findMany({ where: { idempotencyKey: { startsWith: `${key}:` } } });
        if (replay.length > 0) return { jobIds: replay.map((j) => j.id), skipped: [], estimatedCredits: sum(replay), estimatedUsd: round4(replay.reduce((t, j) => t + Number(j.estimateUsd), 0)), started: [], animated: 0, filmQueued: false, waitingForApproval: 0 };
        return this.animateIn(tx, userId, projectId, key);
      }),
    );
  }

  /** The approved shots' videos (and the film once every shot is in), inside the caller's transaction. `dry`: price only. */
  private async animateIn(tx: Tx, userId: string, projectId: string, key: string, dry = false) {
    const [nodes, edges] = await Promise.all([tx.node.findMany({ where: { projectId } }), tx.edge.findMany({ where: { projectId } })]);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const parents = (id: string) => edges.filter((e) => e.toNodeId === id).map((e) => byId.get(e.fromNodeId)!);
    const videos = nodes.filter((n) => n.type === "shot_video");
    const ready = videos.filter((v) => { const k = parents(v.id).filter((p) => p.type === "shot_keyframe"); return k.length > 0 && k.every(keyframeApproved); });
    if (ready.length === 0) throw new UnprocessableEntityException("approve at least one keyframe first");
    const readyIds = new Set(ready.map((v) => v.id));
    const film = nodes.find((n) => n.type === "final_film");
    const filmShots = film ? parents(film.id).filter((p) => p.type === "shot_video") : [];
    const filmQueued = !!film && filmShots.length > 0 && filmShots.every((v) => readyIds.has(v.id));
    const nextKeyframes = new Set(nodes.filter((n) => n.type === "shot_keyframe" && ["idle", "stale", "failed"].includes(n.status) && parents(n.id).some((p) => readyIds.has(p.id))).map((n) => n.id));
    const result = await this.createJobsIn(tx, userId, projectId, key, (n) => readyIds.has(n.id) || nextKeyframes.has(n.id) || (filmQueued && n.id === film!.id), undefined, { dry }); // current outputs are reused (planNode)
    return { ...result, animated: ready.length, filmQueued, waitingForApproval: videos.length - ready.length };
  }

  /**
   * Remake (Quickstart): a new seed on every shot video, then their jobs and the film's (references and keyframes are
   * reused as they are), inside the caller's transaction (project lock held). `dry`: price only (previewIn rolls back).
   */
  async remakeIn(tx: Tx, userId: string, projectId: string, key: string, dry = false) {
    const videos = await tx.node.findMany({ where: { projectId, type: "shot_video" } });
    for (const v of videos) await tx.node.update({ where: { id: v.id }, data: { seed: randomInt(1, 2_147_483_647) } });
    await recomputeStatuses(tx, projectId);
    const ids = new Set([...videos.map((v) => v.id), ...(await tx.node.findMany({ where: { projectId, type: "final_film" }, select: { id: true } })).map((n) => n.id)]);
    return this.createJobsIn(tx, userId, projectId, key, (n) => ids.has(n.id) && n.status !== "succeeded", undefined, { dry });
  }

  /**
   * A price preview: run the SAME job-creating path as the button (same selection, same per-job estimate the budget gate
   * uses) in a transaction that is always rolled back, so nothing is saved, queued, held or charged.
   */
  async previewIn<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    let out: { value: T } | null = null;
    await this.prisma.db.$transaction(async (tx) => {
      out = { value: await fn(tx) };
      throw PREVIEW_ROLLBACK;
    }, { timeout: 20_000 }).catch((e) => { if (e !== PREVIEW_ROLLBACK) throw e; });
    return out!.value;
  }

  /**
   * POST /projects/:id/cancel: "Cancel film". Every queued/running job of the project -> failed "cancelled by user"
   * (credits released, nodes failed), not-yet-relayed outbox rows dropped, the BullMQ jobs removed, and submitted
   * Modal calls cancelled (FunctionCall ids are stored as providerJobId). A job the worker is in the middle of
   * stops at its next check (before submit, at each poll) and never overwrites the cancel.
   */
  async cancelProject(userId: string, projectId: string) {
    const project = await this.prisma.db.project.findFirst({ where: { id: projectId, userId } });
    if (!project) throw new NotFoundException("project not found");
    const jobs = await this.prisma.db.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      const active = await tx.job.findMany({ where: { projectId, status: ACTIVE }, include: { node: { select: { modelId: true } } } });
      if (active.length === 0) return [];
      for (const j of active) await releaseCredits(tx, { jobId: j.id });
      const ids = active.map((j) => j.id);
      // a call already on the GPU was paid for: keep its estimate as its cost; one never submitted cost nothing
      await tx.job.updateMany({ where: { id: { in: ids }, providerJobId: null }, data: { status: "failed", finishedAt: new Date(), error: CANCELLED_BY_USER, costUsd: 0 } });
      await tx.job.updateMany({ where: { id: { in: ids }, status: ACTIVE }, data: { status: "failed", finishedAt: new Date(), error: CANCELLED_BY_USER } });
      for (const j of active.filter((x) => x.providerJobId)) await tx.job.update({ where: { id: j.id }, data: { costUsd: j.estimateUsd } });
      await tx.outbox.deleteMany({ where: { jobId: { in: ids }, status: "pending" } });
      await tx.node.updateMany({ where: { projectId, status: ACTIVE }, data: { status: "failed" } });
      return active;
    });
    let removed = 0, providerCancelled = 0;
    const providerNotCancelled: string[] = [];
    for (const j of jobs) {
      const name = j.kind === "assembly" ? QUEUES.assembly : j.kind === "continuity" ? QUEUES.continuity : QUEUES.generation;
      try { removed += await this.queue(name).remove(j.id); } catch { /* active (locked) in a worker: it sees the cancel itself */ }
      if (!j.providerJobId || !this.registry.has(j.node.modelId)) continue;
      const adapter = this.registry.get(j.node.modelId);
      if (!adapter.cancel) continue;
      if (await adapter.cancel(j.providerJobId).catch(() => false)) providerCancelled++;
      else providerNotCancelled.push(j.id);
    }
    return { cancelled: jobs.length, removedFromQueue: removed, providerCancelled, providerNotCancelled };
  }

  /** GET /projects/:id/cost-preview: the estimated $ shown on each button. */
  async costPreview(userId: string, projectId: string): Promise<CostPreview> {
    const db = this.prisma.db;
    const project = await db.project.findFirst({ where: { id: projectId, userId } });
    if (!project) throw new NotFoundException("project not found");
    const nodes = await db.node.findMany({ where: { projectId } });
    const usdOf = async (list: Node[], model?: (n: Node) => string) => {
      let t = 0;
      for (const n of list) t += (await this.estimate(db, n, model?.(n))).usd;
      return round4(t);
    };
    const approved = [...(await shotApprovals(db, projectId)).values()].filter((s) => s.approved).map((s) => s.video);
    const red = await findRedShots(db, projectId);
    const spend = await spendSoFar(db, projectId);
    return {
      spentUsd: round4(spend.project),
      filmBudgetUsd: env.FILM_BUDGET_USD,
      todayUsd: round4(spend.day),
      dailyLimitUsd: env.DAILY_SPEND_USD,
      generateUsd: await usdOf(nodes.filter((n) => ["idle", "stale", "failed"].includes(n.status))),
      staleUsd: await usdOf(nodes.filter((n) => n.status === "stale")),
      fixUsd: await usdOf(red.flatMap((r) => [r.keyframe, r.video])),
      rerenderFinalUsd: await usdOf(approved, (n) => this.finalModel(n)),
      approvedShots: approved.length,
      ...(await this.actionPrices(userId, projectId)),
      progress: await this.progress(projectId, nodes),
    };
  }

  /**
   * The price on each money button, BEFORE it is pressed: the button's own job-creating path (same selection, same
   * per-job estimate the budget gate counts) run dry in a rolled-back transaction. Nothing is saved, queued or held.
   */
  private async actionPrices(userId: string, projectId: string): Promise<Pick<CostPreview, "animate" | "remake" | "regenerate">> {
    const key = `preview-${randomUUID()}`;
    const animate = await this.previewIn((tx) => this.animateIn(tx, userId, projectId, `${key}-a`, true)).then(actionPrice).catch((e) => {
      if (e instanceof UnprocessableEntityException) return null; // no keyframe approved yet: nothing to animate
      throw e;
    });
    const hasVideos = (await this.prisma.db.node.count({ where: { projectId, type: "shot_video" } })) > 0;
    const remake = hasVideos ? actionPrice(await this.previewIn((tx) => this.remakeIn(tx, userId, projectId, `${key}-m`, true))) : null;
    const regenerate = actionPrice(await this.previewIn((tx) => this.createJobsIn(tx, userId, projectId, `${key}-g`, generateSelection("all"), "regenerate", { dry: true })));
    return { animate, remake, regenerate };
  }

  /** Spend so far (job records: succeeded at cost, in flight at estimate), counts done, and an ETA only from past runs. */
  private async progress(projectId: string, nodes: Node[]): Promise<GenerationProgress> {
    const jobs = await this.prisma.db.job.findMany({ where: { projectId, status: { in: ["succeeded", ...IN_FLIGHT] } }, select: { status: true, costUsd: true, estimateUsd: true } });
    const spentDoneUsd = round4(jobs.filter((j) => j.status === "succeeded").reduce((t, j) => t + Number(j.costUsd ?? j.estimateUsd), 0));
    const inFlightUsd = round4(jobs.filter((j) => j.status !== "succeeded").reduce((t, j) => t + Number(j.estimateUsd), 0));
    const count = (types: string[]) => { const of = nodes.filter((n) => types.includes(n.type)); return { done: of.filter((n) => n.status === "succeeded").length, total: of.length }; };
    const left = nodes.filter((n) => n.type === "shot_video" && n.modelId !== "still:ffmpeg" && (IN_FLIGHT as readonly string[]).includes(n.status));
    const family = env.PROVIDER_MODE === "mock" || !left[0] ? null : familyOf(left[0].modelId);
    return {
      spentDoneUsd, inFlightUsd,
      clips: count(["shot_video"]), frames: count(["shot_keyframe"]),
      etaMinutes: family ? etaFromHistory(await etaMinutes(this.prisma.db, family, left.length)) : null,
    };
  }

  /**
   * job + outbox + hold, inside the caller's transaction.
   * A final film is an ffmpeg assembly job (no provider), on its own queue.
   */
  private async createJob(tx: Tx, userId: string, node: Node, inputHash: string, idempotencyKey: string, request?: Record<string, unknown>, batch?: ReadonlySet<string>, dry = false) {
    if (node.type === "shot_video") {
      // last line of the storyboard gate (planNode checks it first): read the keyframe approvals fresh
      const into = await tx.edge.findMany({ where: { toNodeId: node.id }, include: { from: true } });
      const gate = keyframeGateReason(node.type, into.map((e) => e.from));
      if (gate) throw new UnprocessableEntityException(gate);
    }
    const assembly = node.type === "final_film";
    const provider = assembly ? "ffmpeg" : node.modelId === UPLOAD_MODEL ? UPLOAD_MODEL : this.registry.get(node.modelId).id;
    const { credits: estimate, usd: estimateUsd } = await this.estimate(tx, node, node.modelId, { batch });
    // a price preview (dry, rolled back by previewIn) only counts: never refused for the budget or the credit balance
    if (!dry) await assertBudget(tx, node.projectId, estimateUsd); // refuses (402) above FILM_BUDGET_USD / DAILY_SPEND_USD

    const job = await tx.job.create({
      // Kaggle removed: a shot moved off a retired model says so on its job record (request.modelSwap; never a silent swap)
      data: { projectId: node.projectId, nodeId: node.id, kind: assembly ? "assembly" : "generation", provider, costEstimate: estimate, estimateUsd, inputHash, idempotencyKey, ...(request ? { request: request as Prisma.InputJsonValue } : {}) },
    });
    await tx.outbox.create({ data: { jobId: job.id, queue: assembly ? QUEUES.assembly : QUEUES.generation, payload: { jobId: job.id } } });
    if (!dry) await holdCredits(tx, { userId, jobId: job.id, amount: estimate });
    // a new keyframe image needs a new yes: any keyframe job clears the approval (also in memory, so a video later
    // in the same batch sees it)
    const resetApproval = node.type === "shot_keyframe";
    await tx.node.update({ where: { id: node.id }, data: { status: "queued", ...(resetApproval ? { approved: null } : {}) } });
    if (resetApproval) node.approved = null;
    return { jobId: job.id, estimate, estimateUsd };
  }
}

/** A location plate that IS the user's photo (role "location"): copied by the worker, no provider. */
const UPLOAD_MODEL = "upload:reference";

const sum = (jobs: { costEstimate: number }[]) => jobs.reduce((s, j) => s + j.costEstimate, 0);

/**
 * Maps ledger errors to HTTP 402, and handles the double-click race: two
 * requests with the same key at the same moment -> the second hits the
 * unique index (P2002) -> retry once, which now finds the first one's job.
 */
export async function withIdempotency<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof InsufficientCreditsError) {
      throw new HttpException({ message: err.message, available: err.available, needed: err.needed }, HttpStatus.PAYMENT_REQUIRED);
    }
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return run();
    throw err;
  }
}

/** A shot video moved off a retired video model: from what, to what, why. */
export interface ModelSwap { from: string; to: string; reason: string }

/**
 * Kaggle removed (Shayan 2026-11-26): an older project whose shot videos (or whose pick) still name a retired model
 * moves them to this server's default video model before any job is made, inside the caller's transaction. The swap is
 * logged and returned (the job record keeps it as request.modelSwap); the nodes go stale (their model is part of the
 * hash) so they are made again. A retired pick on the project is cleared. Nothing retired: nothing changes.
 */
export async function retireVideoModels(tx: Tx, projectId: string, quiet = false): Promise<Map<string, ModelSwap>> {
  const out = new Map<string, ModelSwap>();
  const nodes = await tx.node.findMany({ where: { projectId, type: "shot_video", OR: RETIRED_VIDEO_MODELS.map((r) => ({ modelId: { startsWith: r.prefix } })) }, select: { id: true, modelId: true } });
  const project = await tx.project.findUnique({ where: { id: projectId }, select: { videoModelId: true } });
  const pickRetired = retiredVideoModel(project?.videoModelId);
  if (pickRetired) await tx.project.update({ where: { id: projectId }, data: { videoModelId: null } });
  if (!nodes.length) return out;
  const to = videoModelFor(pickRetired ? null : project?.videoModelId);
  for (const n of nodes) {
    const swap = { from: n.modelId, to: to.modelId, reason: retiredVideoModel(n.modelId)! };
    await tx.node.update({ where: { id: n.id }, data: { modelId: to.modelId, provider: to.provider } });
    out.set(n.id, swap);
  }
  await recomputeStatuses(tx, projectId);
  if (!quiet) Logger.warn(`${nodes.length} shot video(s) of project ${projectId} moved off a retired model to ${to.modelId} (${out.values().next().value!.reason})`, "Jobs");
  return out;
}
