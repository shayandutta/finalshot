import { Injectable, NotFoundException } from "@nestjs/common";
import type { ContinuityResult, Job } from "@frameloop/db";
import type { FilmFinish, ReportAttempt, ReportShot, ReportVerdict, RunReport } from "@frameloop/shared";
import { PrismaService } from "../prisma.service";
import { isWeakerJudge, round4 } from "@frameloop/shared";
import { shotApprovals } from "../jobs/approval";
import { StorageService } from "../storage.service";

/**
 * The A7 finishing record of the take the film node holds (the assembly job that wrote its outputKey):
 * null when finishing was off for it. The raw (unfinished) file's key stays server-side.
 */
export function filmFinish(jobs: Pick<Job, "kind" | "outputKey" | "request">[], filmKey: string | null): FilmFinish | null {
  if (!filmKey) return null;
  const take = jobs.find((j) => j.kind === "assembly" && j.outputKey === filmKey);
  const rec = (take?.request as { finish?: { applied?: boolean; reason?: string } } | null)?.finish;
  return rec && typeof rec.applied === "boolean" ? { applied: rec.applied, reason: rec.reason ?? null } : null;
}

const verdict = (r: ContinuityResult): ReportVerdict => ({ score: r.score, model: r.judgeModel, weaker: isWeakerJudge(r.judgeModel), sameFace: r.sameFace, reason: r.reason, checkedAt: r.createdAt.toISOString() });

/**
 * Run report: every shot, every attempt, continuity scores, retries, credits,
 * LLM spend, and the north-star metric "regenerations per accepted shot".
 * Read-only; built from the job table, the ledger and continuity results.
 */
@Injectable()
export class ReportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async build(userId: string, projectId: string): Promise<RunReport> {
    const db = this.prisma.db;
    const project = await db.project.findFirst({ where: { id: projectId, userId } });
    if (!project) throw new NotFoundException("project not found");

    const [nodes, edges, jobs, results, llm] = await Promise.all([
      db.node.findMany({ where: { projectId }, orderBy: { createdAt: "asc" } }),
      db.edge.findMany({ where: { projectId } }),
      db.job.findMany({ where: { projectId }, orderBy: { createdAt: "asc" } }),
      db.continuityResult.findMany({ where: { node: { projectId } }, orderBy: { createdAt: "desc" }, include: { job: { select: { inputHash: true } } } }),
      db.llmCall.findMany({ where: { projectId } }),
    ]);
    const ledger = await db.creditEntry.findMany({ where: { jobId: { in: jobs.map((j) => j.id) } } });
    const charged = new Map(ledger.filter((e) => e.type === "capture").map((e) => [e.jobId!, e.amount]));

    const attempts = (nodeId: string): ReportAttempt[] =>
      jobs
        .filter((j) => j.nodeId === nodeId && j.kind !== "continuity")
        .map((j: Job) => ({
          jobId: j.id,
          status: j.status,
          error: j.error,
          credits: charged.get(j.id) ?? 0,
          model: j.provider,
          estimateUsd: Number(j.estimateUsd),
          costUsd: j.costUsd === null ? null : Number(j.costUsd),
          prompt: (j.request as { prompt?: string } | null)?.prompt ?? null,
          gate: (j.request as { gate?: ReportAttempt["gate"] } | null)?.gate,
          createdAt: j.createdAt.toISOString(),
          seconds: j.startedAt && j.finishedAt ? Math.round((j.finishedAt.getTime() - j.startedAt.getTime()) / 100) / 10 : null,
        }));

    // film order: the final film's shotOrder, then any other shot videos by creation
    const film = nodes.find((n) => n.type === "final_film") ?? null;
    const videos = nodes.filter((n) => n.type === "shot_video");
    const order = ((film?.params as { shotOrder?: string[] } | undefined)?.shotOrder ?? []).filter((id) => videos.some((v) => v.id === id));
    const ordered = [...order.map((id) => videos.find((v) => v.id === id)!), ...videos.filter((v) => !order.includes(v.id))];

    const approvals = await shotApprovals(db, projectId);
    const paid = (a: ReportAttempt[]) => a.reduce((s, x) => s + (x.costUsd ?? 0), 0);
    const shots: ReportShot[] = ordered.map((video, i) => {
      const keyframe = nodes.find((n) => n.type === "shot_keyframe" && edges.some((e) => e.fromNodeId === n.id && e.toNodeId === video.id)) ?? null;
      const mine = results.filter((r) => r.nodeId === video.id);
      const current = mine.find((r) => r.job.inputHash === video.outputHash);
      return {
        index: i + 1,
        videoNodeId: video.id,
        keyframeNodeId: keyframe?.id ?? null,
        action: String((keyframe?.params as { action?: string } | undefined)?.action ?? ""),
        durationSec: Number((video.params as { durationSec?: number }).durationSec ?? 0),
        fixRounds: keyframe?.fixRounds ?? 0,
        keyframeAttempts: keyframe ? attempts(keyframe.id) : [],
        videoAttempts: attempts(video.id),
        verdicts: mine.map(verdict),
        current: current ? verdict(current) : null,
        accepted: current?.score === "green" || current?.score === "amber",
        approved: approvals.get(video.id)?.approved ?? false,
        costUsd: round4(paid(keyframe ? attempts(keyframe.id) : []) + paid(attempts(video.id))),
      };
    });

    const accepted = shots.filter((s) => s.accepted).length;
    const videoGenerations = shots.reduce((n, s) => n + s.videoAttempts.filter((a) => a.status === "succeeded").length, 0);
    const work = jobs.filter((j) => j.kind !== "continuity");
    const sum = (type: string) => ledger.filter((e) => e.type === type).reduce((s, e) => s + e.amount, 0);
    const settled = new Set(ledger.filter((e) => e.type !== "hold").map((e) => e.jobId));
    const byPurpose: Record<string, number> = {};
    for (const c of llm) byPurpose[c.purpose] = (byPurpose[c.purpose] ?? 0) + 1;

    return {
      projectId,
      title: project.title,
      film: film ? { nodeId: film.id, status: film.status, url: film.outputKey ? await this.storage.storage.presignedUrl(film.outputKey, 3600) : null, finish: filmFinish(jobs, film.outputKey) } : null,
      shots,
      filmTakes: await Promise.all(
        jobs.filter((j) => j.kind === "assembly" && j.status === "succeeded" && j.outputKey).reverse().map(async (j) => ({
          jobId: j.id,
          url: await this.storage.storage.presignedUrl(j.outputKey!, 3600),
          createdAt: j.createdAt.toISOString(),
          seconds: j.startedAt && j.finishedAt ? Math.round((j.finishedAt.getTime() - j.startedAt.getTime()) / 1000) : null,
          judgeWeaker: shots.some((s) => s.current?.weaker),
        })),
      ),
      totals: {
        shots: shots.length,
        wallSeconds: (() => {
          const filmJob = [...jobs].reverse().find((j) => j.kind === "assembly" && j.status === "succeeded" && j.finishedAt);
          const first = jobs[0];
          return filmJob && first ? Math.round((filmJob.finishedAt!.getTime() - first.createdAt.getTime()) / 1000) : null;
        })(),
        acceptedShots: accepted,
        videoGenerations,
        regenerationsPerAcceptedShot: accepted ? Math.round(((videoGenerations - accepted) / accepted) * 100) / 100 : null,
        jobs: {
          succeeded: work.filter((j) => j.status === "succeeded").length,
          failed: work.filter((j) => j.status === "failed").length,
          retries: work.reduce((n, j) => n + Math.max(0, j.attempts - 1), 0),
        },
        credits: {
          charged: sum("capture"),
          released: sum("release"),
          held: ledger.filter((e) => e.type === "hold" && !settled.has(e.jobId)).reduce((s, e) => s + e.amount, 0),
        },
        usd: (() => {
          const typeOf = new Map(nodes.map((n) => [n.id, n.type]));
          const cost = (pred: (j: Job) => boolean) => round4(jobs.filter(pred).reduce((s, j) => s + Number(j.costUsd ?? 0), 0));
          const llmUsd = round4(llm.reduce((s, c) => s + c.costUsd, 0));
          const byStage = {
            references: cost((j) => ["character_sheet", "location_ref"].includes(typeOf.get(j.nodeId) ?? "")),
            keyframes: cost((j) => typeOf.get(j.nodeId) === "shot_keyframe"),
            videos: cost((j) => typeOf.get(j.nodeId) === "shot_video"),
            llm: llmUsd,
          };
          const byTier: Record<string, number> = {};
          for (const j of jobs) if (typeOf.get(j.nodeId) === "shot_video" && j.costUsd !== null) {
            const tier = (j.request as { model?: string } | null)?.model?.includes("/fast/") ? "draft" : "final";
            byTier[tier] = round4((byTier[tier] ?? 0) + Number(j.costUsd));
          }
          return { total: round4(byStage.references + byStage.keyframes + byStage.videos + llmUsd), byStage, byTier };
        })(),
        judge: (() => {
          const model = [...llm].filter((c) => c.purpose === "continuity").sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]?.model ?? null;
          const weaker = !!model && /lite/.test(model);
          return { model, weaker, note: weaker ? "flash-lite judge: outfit checks weaker" : null };
        })(),
        llm: {
          calls: llm.length,
          failedCalls: llm.filter((c) => !c.ok).length,
          byPurpose,
          inputTokens: llm.reduce((s, c) => s + c.inputTokens, 0),
          outputTokens: llm.reduce((s, c) => s + c.outputTokens, 0),
          costUsd: Math.round(llm.reduce((s, c) => s + c.costUsd, 0) * 10_000) / 10_000,
        },
      },
    };
  }
}
