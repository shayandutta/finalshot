import { Injectable, NotFoundException, OnModuleDestroy } from "@nestjs/common";
import { recordPipelineEvent, SHOWCASE_CHANNEL, type PipelineEvent } from "@frameloop/db";
import type { LiveStatus, PipelineStage, PublicPipelineEvent } from "@frameloop/shared";
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { env } from "../env";
import { PrismaService } from "../prisma.service";
import { StorageService } from "../storage.service";

/** A run counts as live until it reaches "done" or has been quiet for this long. */
const IDLE_MS = 30 * 60_000;

/**
 * Pipeline runs and their events (SPEC_ADDENDUM_2 §4): starting runs, recording
 * API-side stages (script, shotlist, fix), and turning stored events into the
 * sanitized public shape (labels, stage, status, presigned thumbnails only).
 */
@Injectable()
export class PipelineService implements OnModuleDestroy {
  private readonly redis = new Redis(env.REDIS_URL, { lazyConnect: true });

  constructor(private readonly prisma: PrismaService, private readonly storage: StorageService) {}

  async onModuleDestroy() {
    await this.redis.quit().catch(() => undefined);
  }

  /** Begin a new run for a project; later events are grouped under it. */
  async startRun(projectId: string): Promise<string> {
    const runId = `run-${randomUUID().slice(0, 12)}`;
    await this.prisma.db.project.update({ where: { id: projectId }, data: { activeRunId: runId } });
    return runId;
  }

  /** Keep the current run unless it finished or went idle; otherwise start a fresh one. */
  async ensureRun(projectId: string): Promise<string> {
    const p = await this.prisma.db.project.findUnique({ where: { id: projectId }, select: { activeRunId: true } });
    if (p?.activeRunId) {
      const last = await this.prisma.db.pipelineEvent.findFirst({ where: { runId: p.activeRunId }, orderBy: { ts: "desc" } });
      if (!last || (last.stage !== "done" && Date.now() - last.ts.getTime() < IDLE_MS)) return p.activeRunId;
    }
    return this.startRun(projectId);
  }

  /** API-side stages (script / shotlist / fix). */
  async record(projectId: string, stage: PipelineStage, status: string, message?: string) {
    const rec = await recordPipelineEvent(this.prisma.db, { projectId, stage, status, message });
    if (rec?.showcase) {
      if (this.redis.status === "wait") await this.redis.connect();
      await this.redis.publish(SHOWCASE_CHANNEL, JSON.stringify({ projectId, runId: rec.row.runId, eventId: rec.row.id }));
    }
  }

  /** Stored event -> public event. Never exposes ids, keys or internal URLs. */
  async sanitize(e: PipelineEvent): Promise<PublicPipelineEvent> {
    const p = e.payload as { label?: string; message?: string; outputKey?: string; continuity?: PublicPipelineEvent["continuity"] };
    return {
      ts: e.ts.toISOString(),
      stage: e.stage as PipelineStage,
      status: e.status,
      label: p.label ?? e.stage,
      ...(p.message ? { message: p.message } : {}),
      ...(p.continuity ? { continuity: p.continuity } : {}),
      ...(p.outputKey?.endsWith(".png") ? { thumbUrl: await this.storage.storage.presignedUrl(p.outputKey, 3600) } : {}),
    };
  }

  async runEvents(runId: string): Promise<PublicPipelineEvent[]> {
    const rows = await this.prisma.db.pipelineEvent.findMany({ where: { runId }, orderBy: { ts: "asc" }, take: 2000 });
    return Promise.all(rows.map((r) => this.sanitize(r)));
  }

  /** Live if the showcase project's run is still going; otherwise the latest finished showcase run as a replay. */
  async liveStatus(): Promise<LiveStatus> {
    const showcase = await this.prisma.db.project.findFirst({ where: { showcase: true, activeRunId: { not: null } }, select: { id: true, title: true, activeRunId: true } });
    if (showcase?.activeRunId) {
      const [first, last] = await Promise.all([
        this.prisma.db.pipelineEvent.findFirst({ where: { runId: showcase.activeRunId }, orderBy: { ts: "asc" } }),
        this.prisma.db.pipelineEvent.findFirst({ where: { runId: showcase.activeRunId }, orderBy: { ts: "desc" } }),
      ]);
      if (first && last && last.stage !== "done" && Date.now() - last.ts.getTime() < IDLE_MS) {
        return { mode: "live", runId: showcase.activeRunId, title: showcase.title, startedAt: first.ts.toISOString() };
      }
    }
    // latest showcase run that has events (finished or idle) -> replay
    const recorded = await this.prisma.db.pipelineEvent.findFirst({ where: { project: { showcase: true } }, orderBy: { ts: "desc" }, include: { project: { select: { title: true } } } });
    if (!recorded) return { mode: "none" };
    return { mode: "replay", runId: recorded.runId, title: recorded.project.title, recordedAt: recorded.ts.toISOString() };
  }

  /** In-app drawer: the project's latest run + per-stage durations, retries and free-tier usage. */
  async projectPipeline(userId: string, projectId: string) {
    const project = await this.prisma.db.project.findFirst({ where: { id: projectId, userId }, select: { activeRunId: true } });
    if (!project) throw new NotFoundException("project not found");
    if (!project.activeRunId) return { runId: null, events: [], stats: null };
    const rows = await this.prisma.db.pipelineEvent.findMany({ where: { runId: project.activeRunId }, orderBy: { ts: "asc" } });
    const from = rows[0]?.ts ?? new Date();
    const to = rows.at(-1)?.ts ?? new Date();
    const jobs = await this.prisma.db.job.findMany({ where: { projectId, createdAt: { gte: new Date(from.getTime() - 60_000) } }, select: { provider: true, attempts: true, startedAt: true, finishedAt: true, status: true } });
    const minutes = (p: string) => jobs.filter((j) => j.provider.startsWith(p) && j.startedAt && j.finishedAt).reduce((s, j) => s + (j.finishedAt!.getTime() - j.startedAt!.getTime()) / 60_000, 0);
    const byStage: Record<string, { first: string; last: string; count: number }> = {};
    for (const r of rows) {
      const s = (byStage[r.stage] ??= { first: r.ts.toISOString(), last: r.ts.toISOString(), count: 0 });
      s.last = r.ts.toISOString();
      s.count++;
    }
    return {
      runId: project.activeRunId,
      events: await Promise.all(rows.map((r) => this.sanitize(r))),
      stats: {
        startedAt: from.toISOString(),
        elapsedSec: Math.round((to.getTime() - from.getTime()) / 1000),
        stages: byStage,
        retries: jobs.reduce((n, j) => n + Math.max(0, j.attempts - 1), 0),
        kaggleMinutes: Math.round(minutes("kaggle") * 10) / 10,
        cloudflareImages: jobs.filter((j) => j.provider.startsWith("cf:") && j.status === "succeeded").length,
        llmCalls: await this.prisma.db.llmCall.count({ where: { projectId, createdAt: { gte: from } } }),
      },
    };
  }
}
