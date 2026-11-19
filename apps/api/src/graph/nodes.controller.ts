import { Body, Controller, Delete, Param, Patch } from "@nestjs/common";
import { PatchNodeBody } from "@frameloop/shared";
import { UserId } from "../common/user-id.decorator";
import { validate } from "../common/validate";
import { GraphService } from "./graph.service";

@Controller("nodes")
export class NodesController {
  constructor(private readonly graph: GraphService) {}

  /** Edit params -> { node, newlyStale, staleNodeIds, estimatedCredits }. Never regenerates. */
  @Patch(":id")
  update(@UserId() userId: string, @Param("id") id: string, @Body() body: unknown) {
    return this.graph.updateNode(userId, id, validate(PatchNodeBody, body));
  }

  @Delete(":id")
  remove(@UserId() userId: string, @Param("id") id: string) {
    return this.graph.deleteNode(userId, id);
  }
}
