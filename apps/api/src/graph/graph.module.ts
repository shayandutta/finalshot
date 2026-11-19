import { Module } from "@nestjs/common";
import { EdgesController } from "./edges.controller";
import { GraphService } from "./graph.service";
import { NodesController } from "./nodes.controller";
import { ProjectsController } from "./projects.controller";

@Module({
  controllers: [ProjectsController, NodesController, EdgesController],
  providers: [GraphService],
  exports: [GraphService],
})
export class GraphModule {}
