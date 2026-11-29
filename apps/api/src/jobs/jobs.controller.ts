import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Res } from "@nestjs/common";
import { ApprovalBody, RetakeBody } from "@frameloop/shared";
import type { Response } from "express";
import { z } from "zod";
import { UserId } from "../common/user-id.decorator";
import { validate } from "../common/validate";
import { StorageService } from "../storage.service";
import { JobsService } from "./jobs.service";

const IdempotencyKey = z.string({ error: "Idempotency-Key header is required" }).min(8).max(200);
const Scope = z.enum(["stale", "all"]).default("stale");

@Controller()
export class JobsController {
  constructor(private readonly jobs: JobsService, private readonly storage: StorageService) {}

  /** 202 { jobId } when a job was created (or already exists); 200 { reused: true } when the output is already current. */
  @Post("nodes/:id/generate")
  @HttpCode(202)
  async generateNode(
    @UserId() userId: string,
    @Param("id") id: string,
    @Headers("idempotency-key") key: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.jobs.generateNode(userId, id, validate(IdempotencyKey, key));
    if (result.reused) res.status(200);
    return result;
  }

  /** 202 { jobId }: queue a continuity re-check for a shot video. */
  @Post("nodes/:id/continuity")
  @HttpCode(202)
  continuity(@UserId() userId: string, @Param("id") id: string, @Headers("idempotency-key") key: unknown) {
    return this.jobs.checkContinuity(userId, id, validate(IdempotencyKey, key));
  }

  /** 202 { jobIds, skipped, estimatedCredits }: approved shots again at the final tier, then the film. */
  @Post("projects/:id/rerender-final")
  @HttpCode(202)
  rerenderFinal(@UserId() userId: string, @Param("id") id: string, @Headers("idempotency-key") key: unknown) {
    return this.jobs.rerenderFinal(userId, id, validate(IdempotencyKey, key));
  }

  /** Estimated $ for Generate / Regenerate stale / Fix / Re-render final, and spend so far. */
  @Get("projects/:id/cost-preview")
  costPreview(@UserId() userId: string, @Param("id") id: string) {
    return this.jobs.costPreview(userId, id);
  }

  /** { approved: true | false | null }: a shot video in/out of Re-render final (null = verdict default); a shot keyframe approved for Animate (storyboard). */
  @Patch("nodes/:id/approval")
  approval(@UserId() userId: string, @Param("id") id: string, @Body() body: unknown) {
    return this.jobs.setApproval(userId, id, validate(ApprovalBody, body).approved);
  }

  /** Storyboard "Approve all": { approved, skipped } node ids. Approval only: starts no job (Animate does). */
  @Post("projects/:id/keyframes/approve-all")
  @HttpCode(200)
  approveAllKeyframes(@UserId() userId: string, @Param("id") id: string) {
    return this.jobs.approveAllKeyframes(userId, id);
  }

  /** Part D storyboard: 202 { jobIds, skipped, estimatedCredits }: a new take of this keyframe only (approval cleared). */
  @Post("nodes/:id/redo")
  @HttpCode(202)
  redo(@UserId() userId: string, @Param("id") id: string, @Headers("idempotency-key") key: unknown) {
    return this.jobs.redoKeyframe(userId, id, validate(IdempotencyKey, key));
  }

  /** "Retake clip": { takes (newest first, with URLs), canRetake, blocked, filmStale, estimate }. */
  @Get("nodes/:id/takes")
  async takes(@UserId() userId: string, @Param("id") id: string) {
    const { outputKeys, ...r } = await this.jobs.clipTakes(userId, id);
    const takes = await Promise.all(r.takes.map(async (t) => ({ ...t, outputUrl: await this.storage.storage.presignedUrl(outputKeys[t.jobId]!, 3600) })));
    return { ...r, takes };
  }

  /** "Retake clip": 202 { jobIds, skipped, estimatedCredits }: a new take of this shot's video only (new seed + note). */
  @Post("nodes/:id/retake")
  @HttpCode(202)
  retake(@UserId() userId: string, @Param("id") id: string, @Headers("idempotency-key") key: unknown, @Body() body: unknown) {
    return this.jobs.retakeClip(userId, id, validate(IdempotencyKey, key), validate(RetakeBody, body ?? {}).note || undefined);
  }

  /** "Use this take": 202 { picked, jobIds, filmQueued }: the shot uses it and the film re-assembles + re-finishes. */
  @Post("nodes/:id/takes/:jobId/pick")
  @HttpCode(202)
  pickTake(@UserId() userId: string, @Param("id") id: string, @Param("jobId") jobId: string, @Headers("idempotency-key") key: unknown) {
    return this.jobs.pickTake(userId, id, jobId, validate(IdempotencyKey, key));
  }

  /** "Animate approved shots", the only path to video: 202 { jobIds, skipped, animated, filmQueued, waitingForApproval }. */
  @Post("projects/:id/animate")
  @HttpCode(202)
  animate(@UserId() userId: string, @Param("id") id: string, @Headers("idempotency-key") key: unknown) {
    return this.jobs.animateApproved(userId, id, validate(IdempotencyKey, key));
  }

  /** "Cancel film": { cancelled, removedFromQueue, providerCancelled, providerNotCancelled }. */
  @Post("projects/:id/cancel")
  @HttpCode(200)
  cancel(@UserId() userId: string, @Param("id") id: string) {
    return this.jobs.cancelProject(userId, id);
  }

  /** 202 { jobIds, skipped, estimatedCredits }. ?scope=all also generates idle and failed nodes. */
  @Post("projects/:id/regenerate-stale")
  @HttpCode(202)
  regenerate(@UserId() userId: string, @Param("id") id: string, @Headers("idempotency-key") key: unknown, @Query("scope") scope: unknown) {
    return this.jobs.generateProject(userId, id, validate(IdempotencyKey, key), validate(Scope, scope));
  }
}
