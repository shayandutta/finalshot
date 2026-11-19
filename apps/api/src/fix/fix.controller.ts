import { Body, Controller, Headers, HttpCode, Param, Post, Query, Res } from "@nestjs/common";
import { FixConfirmBody } from "@frameloop/shared";
import type { Response } from "express";
import { z } from "zod";
import { UserId } from "../common/user-id.decorator";
import { validate } from "../common/validate";
import { FixService } from "./fix.service";

const IdempotencyKey = z.string({ error: "Idempotency-Key header is required" }).min(8).max(200);

@Controller("projects/:id/fix-drifted")
export class FixController {
  constructor(private readonly fix: FixService) {}

  /**
   * Without ?confirm: 200 cost preview { shots, needsManual, estimatedCredits }.
   * With ?confirm=true + Idempotency-Key + { shots }: 202 { jobIds, skipped, estimatedCredits }.
   */
  @Post()
  @HttpCode(200)
  async run(
    @UserId() userId: string,
    @Param("id") id: string,
    @Query("confirm") confirm: string | undefined,
    @Headers("idempotency-key") key: unknown,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (confirm !== "true") return this.fix.preview(userId, id);
    const { shots } = validate(FixConfirmBody, body);
    res.status(202);
    return this.fix.confirm(userId, id, validate(IdempotencyKey, key), shots);
  }
}
