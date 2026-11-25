import { BadRequestException, Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post } from "@nestjs/common";
import { ActorPhotoBody, ActorPhotosSchema, LibraryItemBody, LibraryItemPatch, MAX_ACTOR_PHOTOS, type ActorPhoto } from "@frameloop/shared";
import { UserId } from "../common/user-id.decorator";
import { validate } from "../common/validate";
import { PrismaService } from "../prisma.service";
import { StorageService } from "../storage.service";

/**
 * E1 library: the user's saved actors, products, places and looks, used in prompts as @handle. An actor whose photo
 * shows a face needs the user's consent ("this is me, or I have this person's permission"), recorded on the asset
 * (the same consentAt the chat attachments use). Tenant-scoped: every query is by userId.
 */
@Controller("library")
export class LibraryController {
  constructor(private readonly prisma: PrismaService, private readonly storage: StorageService) {}

  @Get()
  async list(@UserId() userId: string) {
    const items = await this.prisma.db.libraryItem.findMany({ where: { userId }, orderBy: [{ kind: "asc" }, { name: "asc" }] });
    const photosOf = (i: { photos: unknown }) => { const p = ActorPhotosSchema.safeParse(i.photos); return p.success ? p.data : []; };
    const ids = items.flatMap((i) => [i.assetId, ...photosOf(i).map((p) => p.assetId)]);
    const assets = new Map((await this.prisma.db.userAsset.findMany({ where: { userId, id: { in: ids } } })).map((a) => [a.id, a]));
    const url = async (id: string) => { const a = assets.get(id); return a ? await this.storage.storage.presignedUrl(a.storageKey, 3600) : null; };
    return Promise.all(items.map(async (i) => {
      const a = assets.get(i.assetId);
      // WORKFLOWS_PLAN Phase 6c: an actor's extra reference photos, tagged by angle and expression
      const photos = await Promise.all(photosOf(i).map(async (p) => ({ ...p, url: await url(p.assetId) })));
      return { ...i, photos, imageUrl: a ? await url(i.assetId) : null, consent: !!a?.consentAt, hasFace: a?.hasFace ?? null };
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
    await this.requireConsent(asset, "actor", b.consent);
    const next = [...photos, { assetId: b.assetId, angle: b.angle, expression: b.expression }];
    return this.prisma.db.libraryItem.update({ where: { id }, data: { photos: next } });
  }

  @Delete(":id/photos/:assetId")
  async removePhoto(@UserId() userId: string, @Param("id") id: string, @Param("assetId") assetId: string) {
    const item = await this.prisma.db.libraryItem.findFirst({ where: { id, userId } });
    if (!item) throw new NotFoundException("library item not found");
    const photos = (ActorPhotosSchema.safeParse(item.photos).data ?? []).filter((p) => p.assetId !== assetId);
    return this.prisma.db.libraryItem.update({ where: { id }, data: { photos } });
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
