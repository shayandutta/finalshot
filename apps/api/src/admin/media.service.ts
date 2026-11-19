import { BadRequestException, Injectable, NotFoundException, OnModuleDestroy } from "@nestjs/common";
import type { AdminUser, MediaAsset } from "@frameloop/db";
import { checkUpload, QUEUES, type MediaAssetView } from "@frameloop/shared";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { env } from "../env";
import { PrismaService } from "../prisma.service";
import { StorageService } from "../storage.service";
import { audit } from "./audit";

/**
 * CMS media (SPEC_ADDENDUM_2 §3.3): the browser uploads straight to MinIO with
 * a presigned PUT (the API never streams big files), then the worker's media
 * job makes poster / preview / optimized versions: processing -> ready | failed.
 */
@Injectable()
export class MediaService implements OnModuleDestroy {
  private readonly queue = new Queue(QUEUES.media, { connection: new Redis(env.REDIS_URL, { maxRetriesPerRequest: null }) });

  constructor(private readonly prisma: PrismaService, private readonly storage: StorageService) {}

  async onModuleDestroy() {
    await this.queue.close();
  }

  /** Step 1: validate type + size, create the asset row, hand back a short-lived upload URL. */
  async createUpload(admin: AdminUser, filename: string, mimeType: string, sizeBytes: number) {
    const ok = checkUpload(mimeType, sizeBytes);
    if ("error" in ok) throw new BadRequestException(ok.error);
    const asset = await this.prisma.db.mediaAsset.create({
      data: { kind: ok.kind, mimeType, sizeBytes, storageKey: "pending", createdBy: admin.id, altText: "" },
    });
    const storageKey = `cms/media/${asset.id}/original.${ok.ext}`;
    await this.prisma.db.mediaAsset.update({ where: { id: asset.id }, data: { storageKey } });
    await audit(this.prisma.db, admin.id, "media.upload.start", "MediaAsset", asset.id, { filename: filename.slice(0, 200), mimeType, sizeBytes });
    return { id: asset.id, uploadUrl: await this.storage.storage.presignedPutUrl(storageKey, mimeType, 900), contentType: mimeType };
  }

  /** Step 2: the browser finished its PUT. Check the object really is there and within limits, then process. */
  async complete(admin: AdminUser, id: string) {
    const asset = await this.find(id);
    if (asset.status !== "uploading") return this.view(asset);
    const head = await this.storage.storage.head(asset.storageKey);
    if (!head) throw new BadRequestException("upload not found in storage; upload the file first");
    const ok = checkUpload(asset.mimeType, head.size);
    if ("error" in ok) {
      await this.storage.storage.remove(asset.storageKey);
      await this.prisma.db.mediaAsset.update({ where: { id }, data: { status: "failed", error: ok.error } });
      throw new BadRequestException(ok.error);
    }
    const updated = await this.prisma.db.mediaAsset.update({ where: { id }, data: { status: "processing", sizeBytes: head.size } });
    await this.queue.add(QUEUES.media, { assetId: id }, { jobId: `media-${id}`, attempts: 3, backoff: { type: "exponential", delay: 5000 }, removeOnComplete: 500, removeOnFail: 500 });
    await audit(this.prisma.db, admin.id, "media.upload.complete", "MediaAsset", id, { sizeBytes: head.size });
    return this.view(updated);
  }

  async list(kind?: string, q?: string) {
    const rows = await this.prisma.db.mediaAsset.findMany({
      where: { status: { not: "uploading" }, ...(kind === "image" || kind === "video" ? { kind } : {}), ...(q ? { OR: [{ altText: { contains: q, mode: "insensitive" } }, { credit: { contains: q, mode: "insensitive" } }] } : {}) },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    return Promise.all(rows.map((r) => this.view(r)));
  }

  async get(id: string) {
    const asset = await this.find(id);
    return { ...(await this.view(asset)), usages: await this.usages(id) };
  }

  async update(admin: AdminUser, id: string, input: { altText?: string; credit?: string | null }) {
    const before = await this.find(id);
    const asset = await this.prisma.db.mediaAsset.update({ where: { id }, data: input });
    await audit(this.prisma.db, admin.id, "media.update", "MediaAsset", id, { from: { altText: before.altText, credit: before.credit }, to: input });
    return this.view(asset);
  }

  /** Delete only if nothing uses it (sections, showcase films, site settings). */
  async remove(admin: AdminUser, id: string) {
    const asset = await this.find(id);
    const used = await this.usages(id);
    if (used.length > 0) throw new BadRequestException(`in use by ${used.join(", ")}`);
    for (const key of [asset.storageKey, asset.posterKey, asset.previewKey, asset.optimizedKey]) if (key) await this.storage.storage.remove(key).catch(() => undefined);
    await this.prisma.db.mediaAsset.delete({ where: { id } });
    await audit(this.prisma.db, admin.id, "media.delete", "MediaAsset", id, { kind: asset.kind });
    return { ok: true };
  }

  /** Where an asset is referenced (section JSON mentions its id; showcase films; settings). */
  private async usages(id: string): Promise<string[]> {
    const [sections, films, settings] = await Promise.all([
      this.prisma.db.$queryRaw<{ id: string; type: string }[]>`SELECT id, type FROM "Section" WHERE data::text LIKE ${"%" + id + "%"}`,
      this.prisma.db.showcaseFilm.findMany({ where: { OR: [{ videoAssetId: id }, { posterAssetId: id }, { canvasAssetId: id }] }, select: { title: true } }),
      this.prisma.db.siteSettings.findMany({ where: { ogImageAssetId: id }, select: { id: true } }),
    ]);
    return [...sections.map((s) => `section ${s.type}`), ...films.map((f) => `showcase "${f.title}"`), ...settings.map(() => "site settings")];
  }

  private async find(id: string) {
    const asset = await this.prisma.db.mediaAsset.findUnique({ where: { id } });
    if (!asset) throw new NotFoundException("media not found");
    return asset;
  }

  private async view(a: MediaAsset): Promise<MediaAssetView> {
    const url = (k: string | null) => (k ? this.storage.storage.presignedUrl(k, 3600) : Promise.resolve(null));
    return {
      id: a.id, kind: a.kind, status: a.status, width: a.width, height: a.height, durationSec: a.durationSec, sizeBytes: a.sizeBytes, mimeType: a.mimeType,
      altText: a.altText, credit: a.credit, error: a.error, createdAt: a.createdAt.toISOString(),
      url: await url(a.status === "ready" ? (a.optimizedKey ?? a.storageKey) : null), posterUrl: await url(a.posterKey), previewUrl: await url(a.previewKey),
    };
  }
}
