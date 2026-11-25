import { BadRequestException, NotFoundException } from "@nestjs/common";
import type { PrismaClient, Storage } from "@frameloop/db";
import { appendFalSpend, FACE_MAX_PHOTOS, FACE_MIN_PHOTOS, faceTrainingStatus, faceTrainUsd, falSpentUsd, startFaceTraining, triggerWordFor, type FalAuth } from "@frameloop/providers";
import { ActorPhotosSchema } from "@frameloop/shared";
import { z } from "zod";

/**
 * Trained face model for an actor (2026-11-26). Training is ONE remote fal job (~$2, a few minutes): started here,
 * then its status is read on demand (GET), no worker queue. The run is paid at submit, so its ledger line is written
 * then (the FAL_MAX_USD cap counts it at once). Consent is required; tenant-scoped by userId.
 */
export const TrainFaceBody = z.object({
  consent: z.literal(true, { message: "confirm these are photos of you, or that you have this person's consent" }),
  /** the price the user saw and confirmed: must equal today's price (no silent change) */
  confirmUsd: z.number().positive(),
});

/** What the photo guide asks for (shown in the UI and in the error when too few photos). */
export const FACE_PHOTO_GUIDE = `${FACE_MIN_PHOTOS}-${FACE_MAX_PHOTOS} photos of only this person: front, both three-quarters, a side view, smiling and neutral, in different light; no sunglasses, hats or filters, face clearly visible.`;

export interface FaceModelDeps {
  db: Pick<PrismaClient, "libraryItem" | "userAsset" | "faceModel">;
  storage: Pick<Storage, "get">;
  fal: FalAuth;
  capUsd: number;
  ledger: string;
}

export type FaceModelView = { id: string; status: string; triggerWord: string; photos: number; costUsd: number; error: string | null; createdAt: Date; updatedAt: Date } | null;

const view = (m: { id: string; status: string; triggerWord: string; photoAssetIds: unknown; costUsd: unknown; error: string | null; createdAt: Date; updatedAt: Date } | null): FaceModelView =>
  m ? { id: m.id, status: m.status, triggerWord: m.triggerWord, photos: Array.isArray(m.photoAssetIds) ? m.photoAssetIds.length : 0, costUsd: Number(m.costUsd), error: m.error, createdAt: m.createdAt, updatedAt: m.updatedAt } : null;

async function actorOf(deps: FaceModelDeps, userId: string, itemId: string) {
  const item = await deps.db.libraryItem.findFirst({ where: { id: itemId, userId } });
  if (!item) throw new NotFoundException("library item not found");
  if (item.kind !== "actor") throw new BadRequestException("only actors (real people) get a face model");
  return item;
}

/** The latest face model of an actor; a training one is checked at fal and updated (ready: the LoRA URL; failed: why). */
export async function faceModelStatus(deps: FaceModelDeps, userId: string, itemId: string): Promise<FaceModelView> {
  await actorOf(deps, userId, itemId);
  const m = await deps.db.faceModel.findFirst({ where: { userId, libraryItemId: itemId }, orderBy: { createdAt: "desc" } });
  if (!m || m.status !== "training" || !m.providerJobId) return view(m);
  const s = await faceTrainingStatus(deps.fal, m.providerJobId).catch(() => ({ state: "running" as const }));
  if (s.state === "running") return view(m);
  const updated = await deps.db.faceModel.update({ where: { id: m.id }, data: s.state === "ready" ? { status: "ready", loraUrl: s.loraUrl, error: null } : { status: "failed", error: s.error } });
  return view(updated);
}

/** Starts training from the actor's main photo + extra photos (FACE_MIN_PHOTOS..FACE_MAX_PHOTOS). */
export async function trainFaceModel(deps: FaceModelDeps, userId: string, itemId: string, body: unknown): Promise<FaceModelView> {
  const parsed = TrainFaceBody.safeParse(body);
  if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message ?? "invalid request");
  const item = await actorOf(deps, userId, itemId);
  const price = faceTrainUsd();
  if (Math.abs(parsed.data.confirmUsd - price) > 0.001) throw new BadRequestException(`the price is now $${price.toFixed(2)}: confirm again`);
  if (!deps.fal.key) throw new BadRequestException("face models need FAL_KEY on the server");
  const busy = await deps.db.faceModel.findFirst({ where: { userId, libraryItemId: itemId, status: "training" } });
  if (busy) throw new BadRequestException("a face model for this actor is already training");
  const extras = ActorPhotosSchema.safeParse(item.photos).data ?? [];
  const ids = [item.assetId, ...extras.map((p) => p.assetId)];
  const assets = await deps.db.userAsset.findMany({ where: { userId, id: { in: ids }, status: "ready", kind: "image" } });
  const ordered = ids.map((id) => assets.find((a) => a.id === id)).filter((a): a is NonNullable<typeof a> => !!a);
  if (ordered.length < FACE_MIN_PHOTOS) throw new BadRequestException(`add ${FACE_MIN_PHOTOS - ordered.length} more photo(s) first (${ordered.length} of ${FACE_MIN_PHOTOS}). ${FACE_PHOTO_GUIDE}`);
  const photos = ordered.slice(0, FACE_MAX_PHOTOS);
  // consent: given now for every photo it trains on (the same consentAt the library and chat attachments use)
  const consentAt = new Date();
  await deps.db.userAsset.updateMany({ where: { userId, id: { in: photos.map((a) => a.id) }, consentAt: null }, data: { consentAt } });
  const ext = (mime: string) => (mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : "png") as "png" | "jpg" | "webp";
  const triggerWord = triggerWordFor(item.id);
  const started = await startFaceTraining(deps.fal, { photos: await Promise.all(photos.map(async (a) => ({ bytes: await deps.storage.get(a.storageKey), ext: ext(a.mimeType) }))), triggerWord }, { capUsd: deps.capUsd, spentUsd: () => falSpentUsd(deps.ledger) });
  appendFalSpend(deps.ledger, { item: `face model training @${item.handle} (${photos.length} photos, ${started.providerJobId.slice(0, started.providerJobId.indexOf("@"))})`, costUsd: started.costUsd });
  const mainKey = ordered[0]!.id === item.assetId ? ordered[0]!.storageKey : (assets.find((a) => a.id === item.assetId)?.storageKey ?? ordered[0]!.storageKey);
  const m = await deps.db.faceModel.create({
    data: { userId, libraryItemId: item.id, mainAssetKey: mainKey, triggerWord, status: "training", providerJobId: started.providerJobId, photoAssetIds: photos.map((a) => a.id), request: started.request as never, costUsd: started.costUsd, consentAt },
  });
  return view(m);
}
