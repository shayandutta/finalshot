import { Module } from "@nestjs/common";
import { JobsModule } from "../jobs/jobs.module";
import { QuickstartModule } from "../quickstart/quickstart.module";
import { FixController } from "./fix.controller";
import { FixService } from "./fix.service";

@Module({ imports: [JobsModule, QuickstartModule], controllers: [FixController], providers: [FixService] })
export class FixModule {}
