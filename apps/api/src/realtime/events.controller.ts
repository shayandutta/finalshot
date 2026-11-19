import { Controller, MessageEvent, NotFoundException, Param, Sse } from "@nestjs/common";
import { defer, interval, map, merge, switchMap, type Observable } from "rxjs";
import { UserId } from "../common/user-id.decorator";
import { PrismaService } from "../prisma.service";
import { EventsService } from "./events.service";

@Controller("projects")
export class EventsController {
  constructor(
    private readonly events: EventsService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * GET /projects/:id/events: Server-Sent Events (SPEC §5.8).
   * The browser's EventSource cannot send headers, so it passes ?token=.
   * A "ping" every 15s keeps idle connections from being closed.
   */
  @Sse(":id/events")
  stream(@UserId() userId: string, @Param("id") projectId: string): Observable<MessageEvent> {
    return defer(async () => {
      const project = await this.prisma.db.project.findFirst({ where: { id: projectId, userId }, select: { id: true } });
      if (!project) throw new NotFoundException("project not found");
    }).pipe(
      switchMap(() =>
        merge(
          this.events.forProject(projectId).pipe(map((data): MessageEvent => ({ data }))),
          interval(15_000).pipe(map((): MessageEvent => ({ type: "ping", data: {} }))),
        ),
      ),
    );
  }
}
