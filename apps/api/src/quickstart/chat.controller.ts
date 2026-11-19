import { BadRequestException, Body, Controller, Get, Param, Post, Put } from "@nestjs/common";
import { checkUpload, SessionCreateBody, SessionMessageBody } from "@frameloop/shared";
import { z } from "zod";
import { UserId } from "../common/user-id.decorator";
import { validate } from "../common/validate";
import { PrismaService } from "../prisma.service";
import { StorageService } from "../storage.service";
import { QuickstartChatService } from "./chat.service";

/** Chat-style Quickstart sessions (dev-token auth, like the rest of the studio API). */
@Controller()
export class QuickstartChatController {
  constructor(private readonly chat: QuickstartChatService) {}

  @Post("quickstart/sessions")
  create(@UserId() userId: string, @Body() body: unknown) {
    const b = validate(SessionCreateBody, body);
    return this.chat.create(userId, b);
  }

  @Get("quickstart/sessions/:id") get(@UserId() u: string, @Param("id") id: string) { return this.chat.get(u, id); }
  @Get("projects/:id/quickstart/session") latest(@UserId() u: string, @Param("id") id: string) { return this.chat.latest(u, id); }

  @Post("quickstart/sessions/:id/messages")
  message(@UserId() u: string, @Param("id") id: string, @Body() body: unknown) {
    return this.chat.message(u, id, validate(SessionMessageBody, body));
  }

  @Put("quickstart/sessions/:id/plan")
  editPlan(@UserId() u: string, @Param("id") id: string, @Body() body: unknown) {
    return this.chat.editPlan(u, id, (body as { plan?: unknown })?.plan);
  }

  @Post("quickstart/sessions/:id/approve") approve(@UserId() u: string, @Param("id") id: string) { return this.chat.approve(u, id); }
  /** New video takes from the same approved plan and images (no re-plan, no new images). */
  @Post("quickstart/sessions/:id/remake") remake(@UserId() u: string, @Param("id") id: string) { return this.chat.remake(u, id); }
  /** { url, filename }: the final mp4, saved as "<film title>.mp4". */
  @Get("projects/:id/film/download") download(@UserId() u: string, @Param("id") id: string) { return this.chat.download(u, id); }
  /** Films for the empty-state hero (showcase + your own; empty if none). */
  @Get("quickstart/hero") hero(@UserId() u: string) { return this.chat.hero(u); }
}

/** Reference images attached in Quickstart (images only, fictional subjects). Presigned upload like the CMS. */
@Controller("assets")
export class UserAssetsController {
  constructor(private readonly prisma: PrismaService, private readonly storage: StorageService) {}

  @Post("uploads")
  async upload(@UserId() userId: string, @Body() body: unknown) {
    const b = validate(z.object({ filename: z.string().min(1).max(255), mimeType: z.string(), sizeBytes: z.number().int().positive() }), body);
    const ok = checkUpload(b.mimeType, b.sizeBytes);
    if ("error" in ok || ok.kind !== "image") throw new BadRequestException("error" in ok ? ok.error : "reference uploads must be images");
    const asset = await this.prisma.db.userAsset.create({ data: { userId, storageKey: "pending", mimeType: b.mimeType, sizeBytes: b.sizeBytes } });
    const storageKey = `users/${userId}/assets/${asset.id}.${ok.ext}`;
    await this.prisma.db.userAsset.update({ where: { id: asset.id }, data: { storageKey } });
    return { id: asset.id, uploadUrl: await this.storage.storage.presignedPutUrl(storageKey, b.mimeType, 900), contentType: b.mimeType };
  }

  @Post(":id/complete")
  async complete(@UserId() userId: string, @Param("id") id: string) {
    const a = await this.prisma.db.userAsset.findFirst({ where: { id, userId } });
    if (!a) throw new BadRequestException("asset not found");
    const head = await this.storage.storage.head(a.storageKey);
    if (!head || head.size > 15 * 1024 * 1024) throw new BadRequestException("upload missing or too large");
    await this.prisma.db.userAsset.update({ where: { id }, data: { status: "ready", sizeBytes: head.size } });
    return { id, url: await this.storage.storage.presignedUrl(a.storageKey, 3600) };
  }

  @Get()
  async list(@UserId() userId: string) {
    const rows = await this.prisma.db.userAsset.findMany({ where: { userId, status: "ready" }, orderBy: { createdAt: "desc" }, take: 100 });
    return Promise.all(rows.map(async (r) => ({ id: r.id, description: r.description, createdAt: r.createdAt, url: await this.storage.storage.presignedUrl(r.storageKey, 3600) })));
  }
}
