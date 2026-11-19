import { Module } from "@nestjs/common";
import { LlmService } from "../llm/llm.service";
import { QuickstartController } from "./quickstart.controller";
import { QuickstartService } from "./quickstart.service";

@Module({ controllers: [QuickstartController], providers: [QuickstartService, LlmService], exports: [LlmService] })
export class QuickstartModule {}
