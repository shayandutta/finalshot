import { ConflictException, HttpException, HttpStatus, Injectable, NotFoundException, Optional, UnprocessableEntityException } from "@nestjs/common";
import { enqueueContinuityJob, holdCredits, InsufficientCreditsError, lockProject, projectHashes, Prisma, type Node } from "@frameloop/db";
import { ProviderRegistry } from "@frameloop/providers";
import { estimateCredits, imageSizeFor, parentsOf, QUEUES, round4, videoSizeFor, topoOrder, type CostPreview, type NodeType } from "@frameloop/shared";
import { assertBudget, spendSoFar } from "./budget";
import { shotApprovals } from "./approval";
import { recomputeStatuses } from "../graph/stale";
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
export class JobsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ProviderRegistry,
    @Optional() private readonly pipeline?: PipelineService, // records pipeline runs (Milestone 15)
  ) {}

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
      const job = await this.createJob(tx, userId, node, hashes.get(id)!, `${key}:${id}`);
      estimatedCredits += job.estimate;
      jobIds.push(job.jobId);
      willBeDone.add(id);
    }
    return { jobIds, skipped, estimatedCredits };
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
    return { credits: adapter.estimateCost(input), usd: adapter.estimateUsd?.(input) ?? 0 };
  }

  /** The model "final" tier videos use: Seedance Standard 720p when paid, else the node's own model. */
  private finalModel(node: Node): string {
    if (node.modelId === "still:ffmpeg") return node.modelId; // ambient shots stay living stills
    return env.PROVIDER_MODE === "paid" ? `fal:${env.SEEDANCE_FINAL_MODEL}` : node.modelId;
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
    if (node.type !== "shot_video") throw new UnprocessableEntityException("only shot videos can be approved");
    const updated = await this.prisma.db.node.update({ where: { id: nodeId }, data: { approved } });
    const state = (await shotApprovals(this.prisma.db, node.projectId)).get(nodeId)!;
    return { nodeId, approved: updated.approved, effective: state.approved };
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
  private async createJob(tx: Tx, userId: string, node: Node, inputHash: string, idempotencyKey: string) {
    const assembly = node.type === "final_film";
    const provider = assembly ? "ffmpeg" : node.modelId === UPLOAD_MODEL ? UPLOAD_MODEL : this.registry.get(node.modelId).id;
    const { credits: estimate, usd: estimateUsd } = await this.estimate(tx, node);
    await assertBudget(tx, node.projectId, estimateUsd); // refuses (402) above FILM_BUDGET_USD / DAILY_SPEND_USD

    const job = await tx.job.create({
      data: { projectId: node.projectId, nodeId: node.id, kind: assembly ? "assembly" : "generation", provider, costEstimate: estimate, estimateUsd, inputHash, idempotencyKey },
    });
    await tx.outbox.create({ data: { jobId: job.id, queue: assembly ? QUEUES.assembly : QUEUES.generation, payload: { jobId: job.id } } });
    await holdCredits(tx, { userId, jobId: job.id, amount: estimate });
    await tx.node.update({ where: { id: node.id }, data: { status: "queued" } });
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
