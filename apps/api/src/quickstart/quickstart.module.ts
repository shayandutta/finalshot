import { Module } from "@nestjs/common";
import { JobsModule } from "../jobs/jobs.module";
import { QuickstartChatController, UserAssetsController } from "./chat.controller";
import { QuickstartChatService } from "./chat.service";
import { LlmService } from "../llm/llm.service";
import { QuickstartController } from "./quickstart.controller";
import { QuickstartService } from "./quickstart.service";

@Module({
  imports: [JobsModule],
  controllers: [QuickstartController, QuickstartChatController, UserAssetsController],
  providers: [QuickstartService, LlmService, QuickstartChatService],
  exports: [LlmService],
})
export class QuickstartModule {}
