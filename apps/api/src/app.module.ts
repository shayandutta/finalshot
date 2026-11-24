import { Module } from "@nestjs/common";
import { WaitlistModule } from "./waitlist/waitlist.controller";
import { APP_GUARD } from "@nestjs/core";
import { AdminModule } from "./admin/admin.module";
import { PipelineModule } from "./pipeline/pipeline.module";
import { AuthGuard } from "./common/auth.guard";
import { FixModule } from "./fix/fix.module";
import { GraphModule } from "./graph/graph.module";
import { HealthController } from "./health.controller";
import { JobsModule } from "./jobs/jobs.module";
import { PrismaModule } from "./prisma.module";
import { QuickstartModule } from "./quickstart/quickstart.module";
import { LibraryModule } from "./library/library.module";
import { RealtimeModule } from "./realtime/realtime.module";
import { ReportModule } from "./report/report.controller";
import { UsageModule } from "./usage/usage.controller";

@Module({
  imports: [PrismaModule, GraphModule, JobsModule, RealtimeModule, QuickstartModule, LibraryModule, FixModule, ReportModule, UsageModule, AdminModule, PipelineModule, WaitlistModule],
  controllers: [HealthController],
  // every route needs the API token unless marked @Public()
  providers: [{ provide: APP_GUARD, useClass: AuthGuard }],
})
export class AppModule {}
