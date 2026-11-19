import { Controller, Get } from "@nestjs/common";
import { creditSummary } from "@frameloop/db";
import { UserId } from "../common/user-id.decorator";
import { PrismaService } from "../prisma.service";

@Controller("credits")
export class CreditsController {
  constructor(private readonly prisma: PrismaService) {}

  /** Balance + the 20 most recent ledger entries. */
  @Get()
  get(@UserId() userId: string) {
    return creditSummary(this.prisma.db, userId);
  }
}
