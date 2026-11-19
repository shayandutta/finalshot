import { Controller, ForbiddenException, Get, Param, Redirect } from "@nestjs/common";
import { UserId } from "../common/user-id.decorator";
import { PrismaService } from "../prisma.service";
import { StorageService } from "../storage.service";

@Controller("media")
export class MediaController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /** GET /media/<key> -> 302 to a short-lived presigned MinIO URL (SPEC §8). */
  @Get("*key")
  @Redirect()
  async get(@UserId() userId: string, @Param("key") raw: string | string[]) {
    const key = Array.isArray(raw) ? raw.join("/") : raw;
    // keys look like projects/<projectId>/...; only the owner may read them
    const projectId = /^projects\/([^/]+)\//.exec(key)?.[1];
    const owned = projectId && (await this.prisma.db.project.findFirst({ where: { id: projectId, userId }, select: { id: true } }));
    if (!owned) throw new ForbiddenException("not your media");
    return { url: await this.storage.storage.presignedUrl(key, 600), statusCode: 302 };
  }
}
