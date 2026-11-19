import { Global, Module } from "@nestjs/common";
import { JobsModule } from "../jobs/jobs.module";
import { AdminLiveController, ProjectPipelineController, PublicLiveController } from "./pipeline.controller";
import { PipelineService } from "./pipeline.service";

/** Global so Jobs / Quickstart / Fix can record pipeline stages without import cycles. */
@Global()
@Module({
  imports: [JobsModule],
  controllers: [PublicLiveController, ProjectPipelineController, AdminLiveController],
  providers: [PipelineService],
  exports: [PipelineService],
})
export class PipelineModule {}
