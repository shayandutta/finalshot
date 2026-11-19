import { Controller, Headers, HttpCode, Param, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { z } from "zod";
import { UserId } from "../common/user-id.decorator";
import { validate } from "../common/validate";
import { JobsService } from "./jobs.service";

const IdempotencyKey = z.string({ error: "Idempotency-Key header is required" }).min(8).max(200);
const Scope = z.enum(["stale", "all"]).default("stale");

@Controller()
export class JobsController {
  constructor(private readonly jobs: JobsService) {}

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

  /** 202 { jobIds, skipped, estimatedCredits }. ?scope=all also generates idle and failed nodes. */
  @Post("projects/:id/regenerate-stale")
  @HttpCode(202)
  regenerate(@UserId() userId: string, @Param("id") id: string, @Headers("idempotency-key") key: unknown, @Query("scope") scope: unknown) {
    return this.jobs.generateProject(userId, id, validate(IdempotencyKey, key), validate(Scope, scope));
  }
}
