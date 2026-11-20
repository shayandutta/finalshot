import { Query, BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put } from "@nestjs/common";
import { FACE_CHECK_SYSTEM } from "@frameloop/llm";
import { LlmService } from "../llm/llm.service";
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

  @Post("quickstart/sessions/:id/approve") approve(@UserId() u: string, @Param("id") id: string, @Query("only") only?: string) { return this.chat.approve(u, id, only === "images" ? "images" : undefined); }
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
  constructor(private readonly prisma: PrismaService, private readonly storage: StorageService, private readonly llm: LlmService) {}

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
    // a photo with a face needs the user's confirmation (it is them / they have permission) before use
    let hasFace = false;
    try {
      const { value } = await this.llm.client.structured(z.object({ hasFace: z.boolean() }), {
        purpose: "face_check", system: FACE_CHECK_SYSTEM, prompt: "Is a human face visible?",
        images: [{ mimeType: a.mimeType, data: await this.storage.storage.get(a.storageKey) }],
      });
      hasFace = value.hasFace;
    } catch {
      hasFace = true; // could not check: ask rather than assume
    }
    await this.prisma.db.userAsset.update({ where: { id }, data: { status: "ready", sizeBytes: head.size, hasFace } });
    return { id, url: await this.storage.storage.presignedUrl(a.storageKey, 3600), hasFace };
  }

  /** "Is this you, or do you have this person's permission?" -> yes. */
  @Patch(":id/consent")
  async consent(@UserId() userId: string, @Param("id") id: string) {
    const a = await this.prisma.db.userAsset.findFirst({ where: { id, userId } });
    if (!a) throw new BadRequestException("asset not found");
    await this.prisma.db.userAsset.update({ where: { id }, data: { consentAt: new Date() } });
    return { id, consent: true };
  }

  /** -> no: the image is removed (storage + row). */
  @Delete(":id")
  @HttpCode(200)
  async remove(@UserId() userId: string, @Param("id") id: string) {
    const a = await this.prisma.db.userAsset.findFirst({ where: { id, userId } });
    if (!a) return { id, removed: false };
    await this.storage.storage.remove(a.storageKey).catch(() => undefined);
    await this.prisma.db.userAsset.delete({ where: { id } });
    return { id, removed: true };
  }

  @Get()
  async list(@UserId() userId: string) {
    const rows = await this.prisma.db.userAsset.findMany({ where: { userId, status: "ready" }, orderBy: { createdAt: "desc" }, take: 100 });
    return Promise.all(rows.map(async (r) => ({ id: r.id, description: r.description, createdAt: r.createdAt, url: await this.storage.storage.presignedUrl(r.storageKey, 3600) })));
  }
}
