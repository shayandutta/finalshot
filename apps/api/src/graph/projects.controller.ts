import { Body, Controller, Get, Param, Post } from "@nestjs/common";
import { CreateNodeBody, CreateProjectBody } from "@frameloop/shared";
import { UserId } from "../common/user-id.decorator";
import { validate } from "../common/validate";
import { GraphService } from "./graph.service";

@Controller("projects")
export class ProjectsController {
  constructor(private readonly graph: GraphService) {}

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
  get(@UserId() userId: string, @Param("id") id: string) {
    return this.graph.getProject(userId, id);
  }

  @Post(":id/nodes")
  addNode(@UserId() userId: string, @Param("id") id: string, @Body() body: unknown) {
    return this.graph.addNode(userId, id, validate(CreateNodeBody, body));
  }
}
