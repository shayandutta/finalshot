import { Body, Controller, Delete, Get, HttpException, HttpStatus, MessageEvent, NotFoundException, Param, Post, Req, Sse, UseGuards } from "@nestjs/common";
import { SHOWCASE_CHANNEL, type AdminUser } from "@frameloop/db";
import { randomUUID } from "node:crypto";
import type { Request } from "express";
import { Redis } from "ioredis";
import { concat, defer, filter, finalize, from, interval, map, merge, mergeMap, type Observable, Subject } from "rxjs";
import { z } from "zod";
import { AdminGuard, CurrentAdmin, Roles } from "../admin/admin.guard";
import { audit } from "../admin/audit";
import { Public } from "../common/public.decorator";
import { UserId } from "../common/user-id.decorator";
import { validate } from "../common/validate";
import { env } from "../env";
import { JobsService } from "../jobs/jobs.service";
import { PrismaService } from "../prisma.service";
import { PipelineService } from "./pipeline.service";

/** One Redis subscription for the public showcase stream, shared by every visitor. */
const showcase$ = new Subject<{ runId: string; eventId: string }>();
let subscribed = false;
function subscribeShowcase() {
  if (subscribed) return;
  subscribed = true;
  const sub = new Redis(env.REDIS_URL);
  void sub.subscribe(SHOWCASE_CHANNEL);
  sub.on("message", (_c, msg) => {
    try { showcase$.next(JSON.parse(msg)); } catch { /* ignore malformed */ }
  });
}
const perIp = new Map<string, number>();

/** Public, no auth: live status, the live SSE stream, and recorded replays. Sanitized events only. */
@Public()
@Controller("public/live")
export class PublicLiveController {
  constructor(private readonly pipeline: PipelineService, private readonly prisma: PrismaService) {}

  @Get("status") status() { return this.pipeline.liveStatus(); }

  @Get("replay")
  async replay() {
    const s = await this.pipeline.liveStatus();
    if (s.mode === "none" || !s.runId) throw new NotFoundException("no recorded run");
    return { ...s, events: await this.pipeline.runEvents(s.runId) };
  }

  /** GET /public/live: history of the running showcase run, then new events as they happen. Max N per IP. */
  @Sse()
  stream(@Req() req: Request): Observable<MessageEvent> {
    const ip = (req.ip ?? "unknown").slice(0, 64);
    if ((perIp.get(ip) ?? 0) >= env.LIVE_MAX_CONNECTIONS_PER_IP) throw new HttpException("too many live connections from this address", HttpStatus.TOO_MANY_REQUESTS);
    perIp.set(ip, (perIp.get(ip) ?? 0) + 1);
    subscribeShowcase();
    return defer(async () => this.pipeline.liveStatus()).pipe(
      mergeMap((s) => {
        if (s.mode !== "live" || !s.runId) return from([{ type: "status", data: s } as MessageEvent]);
        const history = defer(() => this.pipeline.runEvents(s.runId!)).pipe(mergeMap((evs) => from(evs.map((data) => ({ data }) as MessageEvent))));
        const live = showcase$.pipe(
          filter((m) => m.runId === s.runId),
          mergeMap((m) => defer(async () => {
            const row = await this.prisma.db.pipelineEvent.findUnique({ where: { id: m.eventId } });
            return row ? ({ data: await this.pipeline.sanitize(row) } as MessageEvent) : null;
          })),
          filter((x): x is MessageEvent => x !== null),
        );
        return concat(from([{ type: "status", data: s } as MessageEvent]), history, merge(live, interval(15_000).pipe(map(() => ({ type: "ping", data: {} }) as MessageEvent))));
      }),
      finalize(() => perIp.set(ip, Math.max(0, (perIp.get(ip) ?? 1) - 1))),
    );
  }
}

/** In-app Pipeline drawer (dev-token auth, like the rest of the studio API). */
@Controller("projects/:id/pipeline")
export class ProjectPipelineController {
  constructor(private readonly pipeline: PipelineService) {}
  @Get() get(@UserId() userId: string, @Param("id") id: string) { return this.pipeline.projectPipeline(userId, id); }
}

/** Admin: pick the showcase project, start a showcase run, manage recorded runs. */
@Public()
@Controller("admin/live")
@UseGuards(AdminGuard)
@Roles("ADMIN", "EDITOR")
export class AdminLiveController {
  constructor(private readonly prisma: PrismaService, private readonly pipeline: PipelineService, private readonly jobs: JobsService) {}

  @Get("projects")
  projects() {
    return this.prisma.db.project.findMany({ where: { golden: false }, orderBy: { createdAt: "desc" }, take: 100, select: { id: true, title: true, showcase: true, createdAt: true } });
  }

  /** Start: mark the project as the (only) showcase, open a new run, generate everything not up to date. */
  @Post("start")
  async start(@CurrentAdmin() admin: AdminUser, @Body() body: unknown) {
    const { projectId } = validate(z.object({ projectId: z.string().min(1) }), body);
    const project = await this.prisma.db.project.findUnique({ where: { id: projectId } });
    if (!project) throw new NotFoundException("project not found");
    await this.prisma.db.$transaction([
      this.prisma.db.project.updateMany({ where: { showcase: true }, data: { showcase: false } }),
      this.prisma.db.project.update({ where: { id: projectId }, data: { showcase: true } }),
    ]);
    const runId = await this.pipeline.startRun(projectId);
    await this.pipeline.record(projectId, "script", "succeeded", "Showcase run started");
    const result = await this.jobs.generateProject(project.userId, projectId, `showcase-${runId}-${randomUUID().slice(0, 6)}`, "all");
    await audit(this.prisma.db, admin.id, "live.start", "Project", projectId, { runId, jobs: result.jobIds.length });
    return { runId, ...result };
  }

  @Get("runs")
  runs() {
    // one row per recorded run: when, how many events, whether it reached "done"
    return this.prisma.db.$queryRaw`
      SELECT e."runId", p.title, p.showcase, min(e.ts) AS "startedAt", max(e.ts) AS "lastAt",
             count(*)::int AS events, bool_or(e.stage = 'done') AS done
      FROM "PipelineEvent" e JOIN "Project" p ON p.id = e."projectId"
      GROUP BY e."runId", p.title, p.showcase ORDER BY max(e.ts) DESC LIMIT 50`;
  }

  @Delete("runs/:runId")
  async remove(@CurrentAdmin() admin: AdminUser, @Param("runId") runId: string) {
    const { count } = await this.prisma.db.pipelineEvent.deleteMany({ where: { runId } });
    await audit(this.prisma.db, admin.id, "live.run.delete", "PipelineEvent", runId, { events: count });
    return { deleted: count };
  }
}
