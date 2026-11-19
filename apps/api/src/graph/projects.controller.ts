import { Body, Controller, Get, Param, Post } from "@nestjs/common";
import { CreateNodeBody, CreateProjectBody } from "@frameloop/shared";
import { UserId } from "../common/user-id.decorator";
import { validate } from "../common/validate";
import { StorageService } from "../storage.service";
import { PrismaService } from "../prisma.service";
import { continuityByNode } from "./continuity.view";
import { GraphService } from "./graph.service";

@Controller("projects")
export class ProjectsController {
  constructor(
    private readonly graph: GraphService,
    private readonly storage: StorageService,
    private readonly prisma: PrismaService,
  ) {}

  @Post()
  create(@UserId() userId: string, @Body() body: unknown) {
    const { title } = validate(CreateProjectBody, body);
    return this.graph.createProject(userId, title);
  }

  /** Projects + a small read-only summary for the studio cards: poster, shot count, drift, generating. */
  @Get()
  async list(@UserId() userId: string) {
    const projects = await this.graph.listProjects(userId);
    const ids = projects.map((p) => p.id);
    const [nodes, results] = await Promise.all([
      this.prisma.db.node.findMany({ where: { projectId: { in: ids } }, select: { id: true, projectId: true, type: true, status: true, outputKey: true, outputHash: true } }),
      this.prisma.db.continuityResult.findMany({ where: { node: { projectId: { in: ids } } }, orderBy: { createdAt: "desc" }, select: { nodeId: true, score: true, job: { select: { inputHash: true } } } }),
    ]);
    return Promise.all(
      projects.map(async (p) => {
        const mine = nodes.filter((n) => n.projectId === p.id);
        const videos = mine.filter((n) => n.type === "shot_video");
        const verdict = (v: (typeof videos)[number]) => results.find((r) => r.nodeId === v.id && r.job.inputHash === v.outputHash)?.score;
        const poster = mine.find((n) => n.type === "shot_keyframe" && n.outputKey?.endsWith(".png")) ?? mine.find((n) => n.outputKey?.endsWith(".png"));
        return {
          ...p,
          summary: {
            shots: videos.length,
            checked: videos.filter((v) => verdict(v)).length,
            drifted: videos.filter((v) => verdict(v) === "red").length,
            generating: mine.some((n) => ["queued", "running"].includes(n.status)),
            posterUrl: poster?.outputKey ? await this.storage.storage.presignedUrl(poster.outputKey, 3600) : null,
          },
        };
      }),
    );
  }

  @Get(":id")
  async get(@UserId() userId: string, @Param("id") id: string) {
    const project = await this.graph.getProject(userId, id);
    const continuity = await continuityByNode(this.prisma.db, this.storage.storage, id, project.nodes);
    // presigned preview URLs (1h) so <img>/<video> can load straight from MinIO
    const nodes = await Promise.all(
      project.nodes.map(async (n) => ({
        ...n,
        outputUrl: n.outputKey ? await this.storage.storage.presignedUrl(n.outputKey, 3600) : null,
        previewUrl: n.previewKey ? await this.storage.storage.presignedUrl(n.previewKey, 3600) : null,
        ...continuity.get(n.id),
      })),
    );
    return { ...project, nodes };
  }

  /** Use the current PROVIDER_MODE's models for every node (mock -> free). Marks generated nodes stale. */
  @Post(":id/use-current-models")
  useCurrentModels(@UserId() userId: string, @Param("id") id: string) {
    return this.graph.useCurrentModels(userId, id);
  }

  @Post(":id/nodes")
  addNode(@UserId() userId: string, @Param("id") id: string, @Body() body: unknown) {
    return this.graph.addNode(userId, id, validate(CreateNodeBody, body));
  }
}
