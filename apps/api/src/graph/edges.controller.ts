import { Body, Controller, Post } from "@nestjs/common";
import { CreateEdgeBody } from "@frameloop/shared";
import { UserId } from "../common/user-id.decorator";
import { validate } from "../common/validate";
import { GraphService } from "./graph.service";

@Controller("edges")
export class EdgesController {
  constructor(private readonly graph: GraphService) {}

  @Post()
  create(@UserId() userId: string, @Body() body: unknown) {
    return this.graph.addEdge(userId, validate(CreateEdgeBody, body));
  }
}
