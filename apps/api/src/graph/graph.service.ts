import { BadRequestException, ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import type { Prisma } from "@frameloop/db";
import {
  addEdge,
  checkEdgeTypes,
  ParamsSchemas,
  type CreateEdgeInput,
  type CreateNodeInput,
  type DagEdge,
  type NodeType,
  type PatchNodeInput,
} from "@frameloop/shared";
import { PrismaService } from "../prisma.service";
import { validate } from "../common/validate";
import { defaultModel, randomSeed } from "./defaults";
import { lockProject, recomputeStatuses, stalePreview } from "./stale";

/**
 * The one place that changes the graph. The manual canvas and Quickstart
 * (Milestone 5) both go through here, so the rules are enforced once.
 */
@Injectable()
export class GraphService {
  constructor(private readonly prisma: PrismaService) {}

  private get db() {
    return this.prisma.db;
  }

  createProject(userId: string, title: string) {
    return this.db.project.create({ data: { userId, title } });
  }

  listProjects(userId: string) {
    return this.db.project.findMany({ where: { userId, golden: false }, orderBy: { createdAt: "desc" } }); // golden test films live in /admin/golden
  }

  async getProject(userId: string, projectId: string) {
    const project = await this.db.project.findFirst({
      where: { id: projectId, userId },
      include: { nodes: { orderBy: { createdAt: "asc" } }, edges: true },
    });
    if (!project) throw new NotFoundException("project not found");
    return { ...project, stale: stalePreview(project.nodes) };
  }

  async addNode(userId: string, projectId: string, input: CreateNodeInput) {
    await this.assertProject(userId, projectId);
    return createNodeIn(this.db, projectId, input.type, input.params, input.seed);
  }

  /** Edit params/seed, then mark everything whose hash changed as stale. Returns a cost preview. */
  async updateNode(userId: string, nodeId: string, input: PatchNodeInput) {
    const node = await this.findOwnedNode(userId, nodeId);

    return this.db.$transaction(async (tx) => {
      await lockProject(tx, node.projectId);
      const updated = await updateNodeIn(tx, nodeId, input, "reset");
      const { newlyStale, nodes } = await recomputeStatuses(tx, node.projectId);
      const fresh = nodes.find((n) => n.id === nodeId) ?? updated;
      return { node: fresh, ...stalePreview(nodes, newlyStale) };
    });
  }

  /** Add an edge after checking project, types (SPEC §5.1) and cycles (SPEC §5.2). */
  async addEdge(userId: string, input: CreateEdgeInput) {
    const from = await this.findOwnedNode(userId, input.fromNodeId);
    const to = await this.findOwnedNode(userId, input.toNodeId);
    if (from.projectId !== to.projectId) throw new BadRequestException("nodes belong to different projects");
    const projectId = from.projectId;

    return this.db.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      const edge = await connectIn(tx, projectId, from, to);
      // a new parent changes the child's hash, so its output may now be stale
      const { newlyStale, nodes } = await recomputeStatuses(tx, projectId);
      return { edge, ...stalePreview(nodes, newlyStale) };
    });
  }

  /** Delete a node (its edges go with it). Children lose an input, so they may go stale. */
  async deleteNode(userId: string, nodeId: string) {
    const node = await this.findOwnedNode(userId, nodeId);
    return this.db.$transaction(async (tx) => {
      await lockProject(tx, node.projectId);
      // an in-flight job holds credits; deleting under it would leak the hold
      const active = await tx.job.findFirst({ where: { nodeId, status: { in: ["queued", "running", "waiting_quota"] } } });
      if (active) throw new ConflictException("this node is generating; wait for it to finish");
      await tx.node.delete({ where: { id: nodeId } });
      const { newlyStale, nodes } = await recomputeStatuses(tx, node.projectId);
      return stalePreview(nodes, newlyStale);
    });
  }

  async deleteEdge(userId: string, edgeId: string) {
    const edge = await this.db.edge.findFirst({ where: { id: edgeId, project: { userId } } });
    if (!edge) throw new NotFoundException("edge not found");
    return this.db.$transaction(async (tx) => {
      await lockProject(tx, edge.projectId);
      await tx.edge.delete({ where: { id: edgeId } });
      const { newlyStale, nodes } = await recomputeStatuses(tx, edge.projectId);
      return stalePreview(nodes, newlyStale);
    });
  }

  /**
   * Switch a project's nodes to the models the current PROVIDER_MODE uses
   * (e.g. a project built in mock mode -> Cloudflare + Kaggle). A model change
   * changes the content hash, so generated nodes go stale; nothing is regenerated
   * until the user presses Regenerate stale.
   */
  async useCurrentModels(userId: string, projectId: string) {
    await this.assertProject(userId, projectId);
    return this.db.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      const nodes = await tx.node.findMany({ where: { projectId } });
      const { videoModelId } = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { videoModelId: true } });
      let switched = 0;
      for (const n of nodes) {
        const want = defaultModel(n.type as NodeType, videoModelId);
        if (n.modelId === want.modelId || n.modelId === "still:ffmpeg") continue; // living stills stay living stills
        await tx.node.update({ where: { id: n.id }, data: want });
        switched++;
      }
      const { newlyStale, nodes: after } = await recomputeStatuses(tx, projectId);
      return { switched, ...stalePreview(after, newlyStale) };
    });
  }

  private async assertProject(userId: string, projectId: string) {
    const project = await this.db.project.findFirst({ where: { id: projectId, userId }, select: { id: true } });
    if (!project) throw new NotFoundException("project not found");
  }

  private async findOwnedNode(userId: string, nodeId: string) {
    const node = await this.db.node.findFirst({ where: { id: nodeId, project: { userId } } });
    if (!node) throw new NotFoundException(`node ${nodeId} not found`);
    return node;
  }
}

type Tx = Prisma.TransactionClient;

/** Validate params for the node type and insert the node. Used by the canvas and Quickstart. */
export async function createNodeIn(tx: Tx, projectId: string, type: NodeType, rawParams: unknown, seed?: number, planKey?: string) {
  const params = validate(ParamsSchemas[type], rawParams);
  const videoModelId = type === "shot_video" ? (await tx.project.findUnique({ where: { id: projectId }, select: { videoModelId: true } }))?.videoModelId : null;
  return tx.node.create({
    data: { projectId, type, params: params as Prisma.InputJsonValue, seed: seed ?? randomSeed(), planKey: planKey ?? null, ...defaultModel(type, videoModelId) },
  });
}

/** Insert an edge after the type rules (SPEC §5.1) and the cycle check (SPEC §5.2). Caller holds the project lock. */
export async function connectIn(tx: Tx, projectId: string, from: { id: string; type: string }, to: { id: string; type: string }) {
  const edges = await tx.edge.findMany({ where: { projectId }, include: { from: { select: { type: true } } } });

  const parentTypes = edges.filter((e) => e.toNodeId === to.id).map((e) => e.from.type as NodeType);
  const typeError = checkEdgeTypes(from.type as NodeType, to.type as NodeType, parentTypes);
  if (typeError) throw new UnprocessableEntityException(typeError);

  const dagEdges: DagEdge[] = edges.map((e) => ({ from: e.fromNodeId, to: e.toNodeId }));
  try {
    addEdge(dagEdges, { from: from.id, to: to.id });
  } catch (err) {
    throw new UnprocessableEntityException((err as Error).message);
  }
  return tx.edge.create({ data: { projectId, fromNodeId: from.id, toNodeId: to.id } });
}

/**
 * Merge + validate + save new params/seed (caller holds the project lock).
 * A manual edit resets the shot's automatic fix rounds; "fix drifted" counts one.
 * The caller runs recomputeStatuses afterwards.
 */
export async function updateNodeIn(tx: Tx, nodeId: string, input: PatchNodeInput, fixRounds: "reset" | "increment") {
  // re-read under the lock so a concurrent edit is not overwritten
  const current = await tx.node.findUniqueOrThrow({ where: { id: nodeId } });
  const merged = { ...(current.params as Record<string, unknown>), ...input.params };
  const params = validate(ParamsSchemas[current.type as NodeType], merged);
  return tx.node.update({
    where: { id: nodeId },
    data: {
      params: params as Prisma.InputJsonValue,
      seed: input.seed ?? current.seed,
      version: { increment: 1 },
      fixRounds: fixRounds === "reset" ? 0 : { increment: 1 },
    },
  });
}
