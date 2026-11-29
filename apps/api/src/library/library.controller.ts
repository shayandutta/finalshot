import { BadRequestException, Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post } from "@nestjs/common";
import { ACTOR_VIDEO_SEC, ActorPhotoBody, ActorPhotosSchema, ActorVideoBody, actorVideoOf, LibraryItemBody, LibraryItemPatch, MAX_ACTOR_PHOTOS, withActorVideo, type ActorPhoto } from "@frameloop/shared";
import { referenceVideoDuration } from "../quickstart/referenceVideo";
import { UserId } from "../common/user-id.decorator";
import { validate } from "../common/validate";
import { PrismaService } from "../prisma.service";
import { StorageService } from "../storage.service";

/**
 * E1 library: the user's saved actors, products, places and looks, used in prompts as @handle. An actor whose photo
 * shows a face needs the user's consent ("this is me, or I have this person's permission"), recorded on the asset
 * (the same consentAt the chat attachments use). Tenant-scoped: every query is by userId.
 */
/** gap #14: a Kling image element = the frontal (main) photo + 1-3 more (fal); the worker uses the same numbers. */
const KLING_ELEMENT_MIN_PHOTOS = 2, KLING_ELEMENT_MAX_PHOTOS = 4;

@Controller("library")
export class LibraryController {
  constructor(private readonly prisma: PrismaService, private readonly storage: StorageService) {}

  @Get()
  async list(@UserId() userId: string) {
    const items = await this.prisma.db.libraryItem.findMany({ where: { userId }, orderBy: [{ kind: "asc" }, { name: "asc" }] });
    const photosOf = (i: { photos: unknown }) => { const p = ActorPhotosSchema.safeParse(i.photos); return p.success ? p.data : []; };
    const ids = items.flatMap((i) => [i.assetId, ...photosOf(i).map((p) => p.assetId), ...(actorVideoOf(i.photos) ? [actorVideoOf(i.photos)!.assetId] : [])]);
    const assets = new Map((await this.prisma.db.userAsset.findMany({ where: { userId, id: { in: ids } } })).map((a) => [a.id, a]));
    const url = async (id: string) => { const a = assets.get(id); return a ? await this.storage.storage.presignedUrl(a.storageKey, 3600) : null; };
    return Promise.all(items.map(async (i) => {
      const a = assets.get(i.assetId);
      // WORKFLOWS_PLAN Phase 6c: an actor's extra reference photos, tagged by angle and expression
      const photos = await Promise.all(photosOf(i).map(async (p) => ({ ...p, url: await url(p.assetId) })));
      // Leftovers L2 (gap #14): the actor's video element, and what a Kling shot can use as its identity element
      const v = i.kind === "actor" ? actorVideoOf(i.photos) : undefined;
      const va = v ? assets.get(v.assetId) : undefined;
      const video = v && va ? { assetId: v.assetId, durationSec: v.durationSec, url: await url(v.assetId), consent: !!va.consentAt } : null;
      const usable = (id: string) => { const x = assets.get(id); return !!x && x.status === "ready" && x.kind === "image" && !!x.consentAt; };
      const readyPhotos = i.kind !== "actor" || !usable(i.assetId) ? 0 : Math.min(KLING_ELEMENT_MAX_PHOTOS, 1 + photosOf(i).filter((p) => usable(p.assetId)).length);
      const klingElement = i.kind === "actor" ? { photos: readyPhotos, minPhotos: KLING_ELEMENT_MIN_PHOTOS, video: !!(video?.consent && va?.status === "ready"), ready: readyPhotos >= KLING_ELEMENT_MIN_PHOTOS || !!(video?.consent && va?.status === "ready") } : undefined;
      return { ...i, photos, imageUrl: a ? await url(i.assetId) : null, consent: !!a?.consentAt, hasFace: a?.hasFace ?? null, ...(i.kind === "actor" ? { video, klingElement } : {}) };
    }));
  }

  @Post()
  async create(@UserId() userId: string, @Body() body: unknown) {
    const b = validate(LibraryItemBody, body);
    const asset = await this.prisma.db.userAsset.findFirst({ where: { id: b.assetId, userId, status: "ready", kind: "image" } });
    if (!asset) throw new BadRequestException("photo not found or not uploaded yet");
    await this.requireConsent(asset, b.kind, b.consent);
    if (await this.prisma.db.libraryItem.findUnique({ where: { userId_handle: { userId, handle: b.handle } } })) throw new BadRequestException(`@${b.handle} is already used`);
    return this.prisma.db.libraryItem.create({
      data: { userId, kind: b.kind, handle: b.handle, name: b.name, description: b.description || asset.description, assetId: b.assetId, ...(b.kind === "product" && b.labelText ? { labelText: b.labelText } : {}) },
    });
  }

  @Patch(":id")
  async update(@UserId() userId: string, @Param("id") id: string, @Body() body: unknown) {
    const b = validate(LibraryItemPatch, body);
    const item = await this.prisma.db.libraryItem.findFirst({ where: { id, userId } });
    if (!item) throw new NotFoundException("library item not found");
    if (b.handle && b.handle !== item.handle && (await this.prisma.db.libraryItem.findUnique({ where: { userId_handle: { userId, handle: b.handle } } }))) throw new BadRequestException(`@${b.handle} is already used`);
    if (b.consent) await this.prisma.db.userAsset.updateMany({ where: { id: item.assetId, userId }, data: { consentAt: new Date() } });
    return this.prisma.db.libraryItem.update({
      where: { id },
      data: { ...(b.handle ? { handle: b.handle } : {}), ...(b.name ? { name: b.name } : {}), ...(b.description !== undefined ? { description: b.description } : {}), ...(b.labelText !== undefined && item.kind === "product" ? { labelText: b.labelText || null } : {}) },
    });
  }

  /** WORKFLOWS_PLAN §4g-1: add a reference photo to an actor (angle + expression); a face needs consent, as the main photo. */
  @Post(":id/photos")
  async addPhoto(@UserId() userId: string, @Param("id") id: string, @Body() body: unknown) {
    const b = validate(ActorPhotoBody, body);
    const item = await this.prisma.db.libraryItem.findFirst({ where: { id, userId } });
    if (!item) throw new NotFoundException("library item not found");
    if (item.kind !== "actor") throw new BadRequestException("only actors have extra reference photos");
    const photos = (ActorPhotosSchema.safeParse(item.photos).data ?? []) as ActorPhoto[];
    if (photos.length >= MAX_ACTOR_PHOTOS) throw new BadRequestException(`at most ${MAX_ACTOR_PHOTOS} extra photos per actor`);
    if (photos.some((p) => p.assetId === b.assetId) || item.assetId === b.assetId) throw new BadRequestException("this photo is already on the actor");
    const asset = await this.prisma.db.userAsset.findFirst({ where: { id: b.assetId, userId, status: "ready", kind: "image" } });
    if (!asset) throw new BadRequestException("photo not found or not uploaded yet");
    // one consent per actor: once the actor's main photo is consented, more photos of the same person need no new tick
    // (the consent is recorded on each new photo too)
    const main = await this.prisma.db.userAsset.findFirst({ where: { id: item.assetId, userId }, select: { consentAt: true } });
    await this.requireConsent(asset, "actor", b.consent || !!main?.consentAt);
    const next = withActorVideo([...photos, { assetId: b.assetId, angle: b.angle, expression: b.expression }], item.photos);
    return this.prisma.db.libraryItem.update({ where: { id }, data: { photos: next } });
  }

  @Delete(":id/photos/:assetId")
  async removePhoto(@UserId() userId: string, @Param("id") id: string, @Param("assetId") assetId: string) {
    const item = await this.prisma.db.libraryItem.findFirst({ where: { id, userId } });
    if (!item) throw new NotFoundException("library item not found");
    const photos = (ActorPhotosSchema.safeParse(item.photos).data ?? []).filter((p) => p.assetId !== assetId);
    return this.prisma.db.libraryItem.update({ where: { id }, data: { photos: withActorVideo(photos, item.photos) } });
  }

  /**
   * Leftovers L2 (gap #14): an actor's short video (3-8 s, only this person in it, consent recorded on the video) for the
   * Kling video element (fal: one video element per request). One per actor: a new one replaces the old.
   */
  @Post(":id/video")
  async addVideo(@UserId() userId: string, @Param("id") id: string, @Body() body: unknown) {
    const b = validate(ActorVideoBody, body);
    const item = await this.prisma.db.libraryItem.findFirst({ where: { id, userId } });
    if (!item) throw new NotFoundException("library item not found");
    if (item.kind !== "actor") throw new BadRequestException("only actors have a video");
    const asset = await this.prisma.db.userAsset.findFirst({ where: { id: b.assetId, userId, status: "ready", kind: "video" } });
    if (!asset) throw new BadRequestException("video not found or not uploaded yet");
    const sec = await referenceVideoDuration(this.storage.storage, asset.storageKey).catch(() => NaN);
    if (!Number.isFinite(sec)) throw new BadRequestException("could not read the video's length");
    if (sec < ACTOR_VIDEO_SEC.min || sec > ACTOR_VIDEO_SEC.max + 0.05) throw new BadRequestException(`the actor's video is ${ACTOR_VIDEO_SEC.min}-${ACTOR_VIDEO_SEC.max} s (this one is ${sec.toFixed(1)} s): pick a part when you upload it`);
    if (!asset.consentAt) {
      if (!b.consent) throw new BadRequestException("this video shows a person: confirm it is you, or that you have their permission");
      await this.prisma.db.userAsset.update({ where: { id: asset.id }, data: { consentAt: new Date() } });
    }
    const photos = (ActorPhotosSchema.safeParse(item.photos).data ?? []) as ActorPhoto[];
    const video = { kind: "video" as const, assetId: asset.id, durationSec: Math.round(sec * 100) / 100, singlePerson: true as const };
    return this.prisma.db.libraryItem.update({ where: { id }, data: { photos: withActorVideo(photos, item.photos, video) } });
  }

  @Delete(":id/video")
  async removeVideo(@UserId() userId: string, @Param("id") id: string) {
    const item = await this.prisma.db.libraryItem.findFirst({ where: { id, userId } });
    if (!item) throw new NotFoundException("library item not found");
    const photos = (ActorPhotosSchema.safeParse(item.photos).data ?? []) as ActorPhoto[];
    return this.prisma.db.libraryItem.update({ where: { id }, data: { photos: withActorVideo(photos, item.photos, null) } });
  }

  @Delete(":id")
  @HttpCode(204)
  async remove(@UserId() userId: string, @Param("id") id: string) {
    const r = await this.prisma.db.libraryItem.deleteMany({ where: { id, userId } });
    if (!r.count) throw new NotFoundException("library item not found");
  }

  /**
   * A real person is used only with consent, given now (recorded on the photo) or already on it: every actor, and any
   * other item whose photo shows a face (or could not be checked).
   */
  private async requireConsent(asset: { id: string; hasFace: boolean | null; consentAt: Date | null }, kind: string, consent?: boolean) {
    const needs = kind === "actor" || asset.hasFace !== false;
    if (!needs || asset.consentAt) return;
    if (!consent) throw new BadRequestException("this photo shows a person: confirm it is you, or that you have their permission");
    await this.prisma.db.userAsset.update({ where: { id: asset.id }, data: { consentAt: new Date() } });
  }
}
