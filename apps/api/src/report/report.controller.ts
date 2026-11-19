import { Controller, Get, Module, Param } from "@nestjs/common";
import { UserId } from "../common/user-id.decorator";
import { ReportService } from "./report.service";

@Controller("projects/:id/report")
export class ReportController {
  constructor(private readonly reports: ReportService) {}

  @Get()
  get(@UserId() userId: string, @Param("id") id: string) {
    return this.reports.build(userId, id);
  }
}

@Module({ controllers: [ReportController], providers: [ReportService] })
export class ReportModule {}
