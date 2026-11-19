import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AuthGuard } from "./common/auth.guard";
import { GraphModule } from "./graph/graph.module";
import { HealthController } from "./health.controller";
import { JobsModule } from "./jobs/jobs.module";
import { PrismaModule } from "./prisma.module";

@Module({
  imports: [PrismaModule, GraphModule, JobsModule],
  controllers: [HealthController],
  // every route needs the API token unless marked @Public()
  providers: [{ provide: APP_GUARD, useClass: AuthGuard }],
})
export class AppModule {}
