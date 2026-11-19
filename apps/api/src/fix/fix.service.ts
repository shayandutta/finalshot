import { Injectable, NotFoundException, Optional, UnprocessableEntityException } from "@nestjs/common";
import { lockProject } from "@frameloop/db";
import { FIXPLAN_SYSTEM, fixplanPrompt } from "@frameloop/llm";
import { estimateCredits, FixPlanSchema, MAX_FIX_ROUNDS, type FixPreview } from "@frameloop/shared";
import { updateNodeIn } from "../graph/graph.service";
import { recomputeStatuses } from "../graph/stale";
import { JobsService, withIdempotency } from "../jobs/jobs.service";
import { llmHttpError, LlmService } from "../llm/llm.service";
import { PipelineService } from "../pipeline/pipeline.service";
import { PrismaService } from "../prisma.service";
import { findRedShots } from "./redShots";

const p = (n: { params: unknown }) => n.params as Record<string, unknown>;

/**
 * Fix drifted shots (SPEC §6.4):
 * preview -> the planner rewrites each red shot's keyframe prompt, with a cost preview;
 * confirm -> update params, mark stale, regenerate only those shots. Max 2 rounds per shot.
 */
@Injectable()
export class FixService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly llm: LlmService,
    private readonly jobs: JobsService,
    @Optional() private readonly pipeline?: PipelineService,
  ) {}

  async preview(userId: string, projectId: string): Promise<FixPreview> {
    await this.assertProject(userId, projectId);
    const red = await findRedShots(this.prisma.db, projectId);
    const preview: FixPreview = { shots: [], needsManual: [], estimatedCredits: 0 };

    for (const shot of red) {
      if (shot.keyframe.fixRounds >= MAX_FIX_ROUNDS) {
        preview.needsManual.push({ videoNodeId: shot.video.id, keyframeNodeId: shot.keyframe.id, reason: shot.reason });
        continue;
      }
      let plan;
      try {
        ({ value: plan } = await this.llm.client.structured(FixPlanSchema, {
          purpose: "fixplan",
          system: FIXPLAN_SYSTEM,
          prompt: fixplanPrompt({
            reason: shot.reason,
            characters: shot.characters.map((c) => String(p(c).description)),
            action: String(p(shot.keyframe).action),
            camera: String(p(shot.keyframe).camera),
          }),
          projectId,
        }));
      } catch (err) {
        throw llmHttpError(err);
      }
      const credits = estimateCredits("shot_keyframe", p(shot.keyframe)) + estimateCredits("shot_video", p(shot.video));
      preview.shots.push({
        videoNodeId: shot.video.id,
        keyframeNodeId: shot.keyframe.id,
        round: shot.keyframe.fixRounds + 1,
        reason: shot.reason,
        oldPrompt: String(p(shot.keyframe).action),
        newPrompt: plan.newPrompt,
        why: plan.why,
        credits,
      });
      preview.estimatedCredits += credits;
    }
    return preview;
  }

  /**
   * Apply the approved prompts in ONE transaction: new keyframe action
   * (+1 fix round) -> stale -> generation jobs + credit holds for just those
   * keyframes and their videos. Every shot is re-verified: still red, rounds left.
   */
  async confirm(userId: string, projectId: string, key: string, shots: { keyframeNodeId: string; newPrompt: string }[]) {
    await this.assertProject(userId, projectId);
    return withIdempotency(() =>
      this.prisma.db.$transaction(async (tx) => {
        await lockProject(tx, projectId);
        const replay = await tx.job.findMany({ where: { idempotencyKey: { startsWith: `${key}:` } } });
        if (replay.length > 0) return { jobIds: replay.map((j) => j.id), skipped: [], estimatedCredits: replay.reduce((s, j) => s + j.costEstimate, 0) };

        const red = await findRedShots(tx, projectId);
        const targets = new Set<string>();
        for (const s of shots) {
          const shot = red.find((r) => r.keyframe.id === s.keyframeNodeId);
          if (!shot) throw new UnprocessableEntityException(`keyframe ${s.keyframeNodeId} is not behind a red shot (anymore)`);
          if (shot.keyframe.fixRounds >= MAX_FIX_ROUNDS) {
            throw new UnprocessableEntityException(`shot already had ${MAX_FIX_ROUNDS} automatic fixes; it needs a manual edit`);
          }
          await updateNodeIn(tx, shot.keyframe.id, { params: { action: s.newPrompt } }, "increment");
          targets.add(shot.keyframe.id).add(shot.video.id);
        }

        await recomputeStatuses(tx, projectId); // keyframe + video (+ film) go stale
        return this.jobs.createJobsIn(tx, userId, projectId, key, (node) => targets.has(node.id) && node.status === "stale");
      }),
    ).then(async (res) => {
      await this.pipeline?.record(projectId, "fix", "running", `regenerating ${shots.length} drifted shot(s)`);
      return res;
    });
  }

  private async assertProject(userId: string, projectId: string) {
    const project = await this.prisma.db.project.findFirst({ where: { id: projectId, userId }, select: { id: true } });
    if (!project) throw new NotFoundException("project not found");
  }
}
