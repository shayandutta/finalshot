import { Body, Controller, Get, Param, Post } from "@nestjs/common";
import { FACE_MAX_PHOTOS, FACE_MIN_PHOTOS, faceTrainUsd } from "@frameloop/providers";
import { ledgerPath } from "@frameloop/llm";
import { UserId } from "../common/user-id.decorator";
import { env } from "../env";
import { PrismaService } from "../prisma.service";
import { StorageService } from "../storage.service";
import { FACE_PHOTO_GUIDE, faceModelStatus, trainFaceModel, type FaceModelDeps } from "./faceModel.service";

/** Trained face model per actor (2026-11-26): status + train (consent and a confirmed price required). */
@Controller("library")
export class FaceModelController {
  constructor(private readonly prisma: PrismaService, private readonly storage: StorageService) {}

  private deps(): FaceModelDeps {
    return { db: this.prisma.db, storage: this.storage.storage, fal: { key: env.FAL_KEY }, capUsd: env.FAL_MAX_USD, ledger: ledgerPath() };
  }

  @Get(":id/face-model")
  async status(@UserId() userId: string, @Param("id") id: string) {
    return { model: await faceModelStatus(this.deps(), userId, id), priceUsd: faceTrainUsd(), minPhotos: FACE_MIN_PHOTOS, maxPhotos: FACE_MAX_PHOTOS, guide: FACE_PHOTO_GUIDE, available: !!env.FAL_KEY };
  }

  @Post(":id/face-model")
  async train(@UserId() userId: string, @Param("id") id: string, @Body() body: unknown) {
    return { model: await trainFaceModel(this.deps(), userId, id, body) };
  }
}
