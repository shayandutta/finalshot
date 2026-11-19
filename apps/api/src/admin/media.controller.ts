import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { CreateUploadBody, UpdateMediaBody } from "@frameloop/shared";
import type { AdminUser } from "@frameloop/db";
import { Public } from "../common/public.decorator";
import { validate } from "../common/validate";
import { AdminGuard, CurrentAdmin, Roles } from "./admin.guard";
import { MediaService } from "./media.service";

/** Media library API: ADMIN and EDITOR. */
@Public()
@Controller("admin/media")
@UseGuards(AdminGuard)
@Roles("ADMIN", "EDITOR")
export class AdminMediaController {
  constructor(private readonly media: MediaService) {}

  @Post("uploads")
  createUpload(@CurrentAdmin() admin: AdminUser, @Body() body: unknown) {
    const b = validate(CreateUploadBody, body);
    return this.media.createUpload(admin, b.filename, b.mimeType, b.sizeBytes);
  }

  @Post(":id/complete")
  complete(@CurrentAdmin() admin: AdminUser, @Param("id") id: string) {
    return this.media.complete(admin, id);
  }

  @Get()
  list(@Query("kind") kind?: string, @Query("q") q?: string) {
    return this.media.list(kind, q?.slice(0, 100));
  }

  @Get(":id")
  get(@Param("id") id: string) {
    return this.media.get(id);
  }

  @Patch(":id")
  update(@CurrentAdmin() admin: AdminUser, @Param("id") id: string, @Body() body: unknown) {
    return this.media.update(admin, id, validate(UpdateMediaBody, body));
  }

  @Delete(":id")
  remove(@CurrentAdmin() admin: AdminUser, @Param("id") id: string) {
    return this.media.remove(admin, id);
  }
}
