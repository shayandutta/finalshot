import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, UseGuards } from "@nestjs/common";
import type { AdminUser, Prisma } from "@frameloop/db";
import { ShowcaseFilmBody } from "@frameloop/shared";
import { z } from "zod";
import { Public } from "../common/public.decorator";
import { validate } from "../common/validate";
import { PrismaService } from "../prisma.service";
import { AdminGuard, CurrentAdmin, Roles } from "./admin.guard";
import { audit } from "./audit";
import { CmsService } from "./cms.service";

/** Landing page editor API (ADMIN + EDITOR). */
@Public()
@Controller("admin/pages/home")
@UseGuards(AdminGuard)
@Roles("ADMIN", "EDITOR")
export class AdminPagesController {
  constructor(private readonly cms: CmsService) {}

  @Get() get() { return this.cms.get(); }
  @Get("preview") preview() { return this.cms.doc("draft"); }
  @Post("import") @HttpCode(200) importDoc(@CurrentAdmin() a: AdminUser, @Body() body: unknown) { return this.cms.importDoc(a, (body as { landing?: unknown })?.landing); }
  @Put("sections/:id") update(@CurrentAdmin() a: AdminUser, @Param("id") id: string, @Body() body: unknown) { return this.cms.updateSection(a, id, (body as { data?: unknown })?.data); }
  @Put("order") reorder(@CurrentAdmin() a: AdminUser, @Body() body: unknown) { return this.cms.reorder(a, validate(z.object({ ids: z.array(z.string()).max(50) }), body).ids); }
  @Post("publish") @HttpCode(200) publish(@CurrentAdmin() a: AdminUser) { return this.cms.publish(a); }
}

/** Public, read-only: the published landing page (no auth, media via presigned URLs only). */
@Public()
@Controller("public/pages")
export class PublicPagesController {
  constructor(private readonly cms: CmsService) {}
  @Get("home") home() { return this.cms.doc("published"); }
}

/** Showcase films (ADMIN + EDITOR). */
@Public()
@Controller("admin/showcase")
@UseGuards(AdminGuard)
@Roles("ADMIN", "EDITOR")
export class AdminShowcaseController {
  constructor(private readonly prisma: PrismaService) {}

  @Get() list() { return this.prisma.db.showcaseFilm.findMany({ orderBy: [{ order: "asc" }, { title: "asc" }] }); }

  @Post()
  async create(@CurrentAdmin() a: AdminUser, @Body() body: unknown) {
    const data = validate(ShowcaseFilmBody, body);
    const film = await this.prisma.db.showcaseFilm.create({ data: { ...data, order: await this.prisma.db.showcaseFilm.count() } });
    await audit(this.prisma.db, a.id, "showcase.create", "ShowcaseFilm", film.id, { title: film.title });
    return film;
  }

  @Patch(":id")
  async update(@CurrentAdmin() a: AdminUser, @Param("id") id: string, @Body() body: unknown) {
    const data = validate(ShowcaseFilmBody.partial(), body);
    if (!(await this.prisma.db.showcaseFilm.findUnique({ where: { id } }))) throw new NotFoundException("film not found");
    const film = await this.prisma.db.showcaseFilm.update({ where: { id }, data });
    await audit(this.prisma.db, a.id, "showcase.update", "ShowcaseFilm", id, data as Record<string, unknown>);
    return film;
  }

  @Put("order")
  async reorder(@CurrentAdmin() a: AdminUser, @Body() body: unknown) {
    const { ids } = validate(z.object({ ids: z.array(z.string()).max(100) }), body);
    await this.prisma.db.$transaction(ids.map((id, order) => this.prisma.db.showcaseFilm.update({ where: { id }, data: { order } })));
    await audit(this.prisma.db, a.id, "showcase.reorder", "ShowcaseFilm", null, { ids } as Prisma.InputJsonValue as Record<string, unknown>);
    return { ok: true };
  }

  @Delete(":id")
  async remove(@CurrentAdmin() a: AdminUser, @Param("id") id: string) {
    await this.prisma.db.showcaseFilm.delete({ where: { id } });
    await audit(this.prisma.db, a.id, "showcase.delete", "ShowcaseFilm", id);
    return { ok: true };
  }
}
