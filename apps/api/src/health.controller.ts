import { Controller, Get } from "@nestjs/common";
import { Public } from "./common/public.decorator";
import { PrismaService } from "./prisma.service";

@Public()
@Controller("health")
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  /** GET /health: proves the API is up and can reach Postgres. */
  @Get()
  async check() {
    await this.prisma.db.$queryRaw`SELECT 1`;
    return { ok: true };
  }
}
