import { ConflictException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, OnModuleDestroy, Optional, UnprocessableEntityException } from "@nestjs/common";
import { enqueueContinuityJob, holdCredits, InsufficientCreditsError, lockProject, projectHashes, Prisma, releaseCredits, type Node } from "@frameloop/db";
import { ProviderRegistry } from "@frameloop/providers";
import { altClipUsd, CANCELLED_BY_USER, canApproveKeyframe, clipTakes, retakeBlockReason, estimateCredits, imageSizeFor, keyframeApproved, keyframeGateReason, lipSyncEstimateUsd, parentsOf, QUEUES, RETIRED_VIDEO_MODELS, retiredVideoModel, round4, videoSizeFor, topoOrder, type CostPreview, type NodeType } from "@frameloop/shared";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { randomInt } from "node:crypto";
import { assertBudget, spendSoFar } from "./budget";
import { shotApprovals } from "./approval";
import { recomputeStatuses } from "../graph/stale";
import { videoModelFor } from "../graph/defaults";
import { findRedShots } from "../fix/redShots";
import { env } from "../env";
import { PrismaService } from "../prisma.service";
import { IN_FLIGHT, planNode } from "./plan";
import { PipelineService } from "../pipeline/pipeline.service";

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
        return { jobId, reused: false };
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

        const wanted = new Set(scope === "stale" ? ["stale"] : ["idle", "stale", "failed"]);
        const images = (node: Node) => scope !== "images" || (node.type !== "shot_video" && node.type !== "final_film");
        return this.createJobsIn(tx, userId, projectId, key, (node) => wanted.has(node.status) && images(node));
      }),
    );
  }

  /**
   * Create jobs (in topological order) for every node that `include` selects,
   * inside the caller's transaction (project lock already held). Used by
   * regenerate-stale and by "fix drifted shots". A final film in the batch
   * waits in the worker until its shot videos are done. Job keys are `<key>:<nodeId>`.
   */
  async createJobsIn(tx: Tx, userId: string, projectId: string, key: string, include: (node: Node) => boolean) {
    const swaps = await retireVideoModels(tx, projectId);
    const { nodes, dagEdges, hashes } = await projectHashes(tx, projectId);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const parentIds = parentsOf(dagEdges);
    const willBeDone = new Set<string>();
    const jobIds: string[] = [];
    const skipped: { nodeId: string; reason: string }[] = [];
    let estimatedCredits = 0;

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
      const job = await this.createJob(tx, userId, node, hashes.get(id)!, `${key}:${id}`, swaps.get(id));
      estimatedCredits += job.estimate;
      jobIds.push(job.jobId);
      willBeDone.add(id);
    }
    return { jobIds, skipped, estimatedCredits, ...(swaps.size ? { modelSwaps: [...swaps.entries()].map(([nodeId, s]) => ({ nodeId, ...s })) } : {}) };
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
  async estimate(tx: Tx, node: Node, modelId = node.modelId): Promise<{ credits: number; usd: number }> {
    const params = node.params as Record<string, unknown>;
    if (node.type === "final_film") return { credits: estimateCredits("final_film", params), usd: 0 };
    if (modelId === UPLOAD_MODEL) return { credits: 0, usd: 0 }; // the user's own photo, copied
    const adapter = this.registry.get(modelId);
    const project = await tx.project.findUnique({ where: { id: node.projectId }, select: { aspect: true } });
    const size = adapter.capabilities.kind === "video" ? videoSizeFor(project?.aspect, node.modelId) : imageSizeFor(project?.aspect, node.type);
    const refCount = await tx.edge.count({ where: { toNodeId: node.id } }); // keyframes: sheets + location go in as input images
    const input = {
      nodeType: node.type as NodeType, params, prompt: "", seed: node.seed, width: size.width, height: size.height,
      refImages: Array.from({ length: refCount }, () => Buffer.alloc(0)),
      durationSec: typeof params.durationSec === "number" ? params.durationSec : undefined,
    };
    // lip-sync stream: a speaking shot's clip is lip-synced on fal after it is made (counted in the film budget)
    const lipSync = node.type === "shot_video" && params.speech && env.FAL_KEY ? lipSyncEstimateUsd(Math.max(Number(params.durationSec ?? 5), 2)) : 0;
    // gaps #19 / #20: a world-edit / performance shot costs its edit, or the generated clip when it falls back: the larger
    const alt = node.type === "shot_video" && env.FAL_KEY ? altClipUsd(params) : 0;
    return { credits: adapter.estimateCost(input), usd: round4(Math.max(adapter.estimateUsd?.(input) ?? 0, alt) + lipSync) };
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
    return {
      nodeId, takes: clipTakes(node, jobs), outputKeys: Object.fromEntries(jobs.map((j) => [j.id, j.outputKey!])),
      canRetake: state.blocked === null, blocked: state.blocked, filmStale: state.film?.status === "stale",
      // re-finishing is an ffmpeg assembly + the Modal CPU finisher: no $ estimate exists for it (NOT MEASURED)
      estimate: { clipUsd: round4(clip.usd), clipCredits: clip.credits },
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
        return this.createJobsIn(tx, userId, node.projectId, key, (n) => n.id === nodeId);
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
        const film = nodes.find((n) => n.type === "final_film");
        if (!film || film.status === "succeeded") return { picked: jobId, jobIds: [], filmQueued: false };
        const result = await this.createJobsIn(tx, userId, node.projectId, key, (n) => n.id === film.id);
        return { picked: jobId, jobIds: result.jobIds, filmQueued: result.jobIds.length > 0, skipped: result.skipped };
      }),
    );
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
        if (replay.length > 0) return { jobIds: replay.map((j) => j.id), skipped: [], estimatedCredits: sum(replay), animated: 0, filmQueued: false, waitingForApproval: 0 };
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
        const result = await this.createJobsIn(tx, userId, projectId, key, (n) => readyIds.has(n.id) || nextKeyframes.has(n.id) || (filmQueued && n.id === film!.id)); // current outputs are reused (planNode)
        return { ...result, animated: ready.length, filmQueued, waitingForApproval: videos.length - ready.length };
      }),
    );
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
    };
  }

  /**
   * job + outbox + hold, inside the caller's transaction.
   * A final film is an ffmpeg assembly job (no provider), on its own queue.
   */
  private async createJob(tx: Tx, userId: string, node: Node, inputHash: string, idempotencyKey: string, modelSwap?: ModelSwap) {
    if (node.type === "shot_video") {
      // last line of the storyboard gate (planNode checks it first): read the keyframe approvals fresh
      const into = await tx.edge.findMany({ where: { toNodeId: node.id }, include: { from: true } });
      const gate = keyframeGateReason(node.type, into.map((e) => e.from));
      if (gate) throw new UnprocessableEntityException(gate);
    }
    const assembly = node.type === "final_film";
    const provider = assembly ? "ffmpeg" : node.modelId === UPLOAD_MODEL ? UPLOAD_MODEL : this.registry.get(node.modelId).id;
    const { credits: estimate, usd: estimateUsd } = await this.estimate(tx, node);
    await assertBudget(tx, node.projectId, estimateUsd); // refuses (402) above FILM_BUDGET_USD / DAILY_SPEND_USD

    const job = await tx.job.create({
      // Kaggle removed: a shot moved off a retired model says so on its job record (never a silent swap)
      data: { projectId: node.projectId, nodeId: node.id, kind: assembly ? "assembly" : "generation", provider, costEstimate: estimate, estimateUsd, inputHash, idempotencyKey, ...(modelSwap ? { request: { modelSwap } as object } : {}) },
    });
    await tx.outbox.create({ data: { jobId: job.id, queue: assembly ? QUEUES.assembly : QUEUES.generation, payload: { jobId: job.id } } });
    await holdCredits(tx, { userId, jobId: job.id, amount: estimate });
    // a new keyframe image needs a new yes: any keyframe job clears the approval (also in memory, so a video later
    // in the same batch sees it)
    const resetApproval = node.type === "shot_keyframe";
    await tx.node.update({ where: { id: node.id }, data: { status: "queued", ...(resetApproval ? { approved: null } : {}) } });
    if (resetApproval) node.approved = null;
    return { jobId: job.id, estimate };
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
export async function retireVideoModels(tx: Tx, projectId: string): Promise<Map<string, ModelSwap>> {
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
  Logger.warn(`${nodes.length} shot video(s) of project ${projectId} moved off a retired model to ${to.modelId} (${out.values().next().value!.reason})`, "Jobs");
  return out;
}
