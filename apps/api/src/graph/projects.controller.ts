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

  @Get()
  list(@UserId() userId: string) {
    return this.graph.listProjects(userId);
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
        ...continuity.get(n.id),
      })),
    );
    return { ...project, nodes };
  }

  @Post(":id/nodes")
  addNode(@UserId() userId: string, @Param("id") id: string, @Body() body: unknown) {
    return this.graph.addNode(userId, id, validate(CreateNodeBody, body));
  }
}
