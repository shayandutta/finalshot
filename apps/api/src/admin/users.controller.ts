import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Patch, Post, UseGuards } from "@nestjs/common";
import { CreateAdminBody, UpdateAdminBody } from "@frameloop/shared";
import type { AdminUser } from "@frameloop/db";
import { randomBytes } from "node:crypto";
import { Public } from "../common/public.decorator";
import { validate } from "../common/validate";
import { PrismaService } from "../prisma.service";
import { AdminGuard, CurrentAdmin, Roles } from "./admin.guard";
import { audit } from "./audit";
import { AdminAuthService } from "./auth.service";

/** User management: ADMIN only (EDITORs get 403 from the guard). */
@Public()
@Controller("admin/users")
@UseGuards(AdminGuard)
@Roles("ADMIN")
export class AdminUsersController {
  constructor(private readonly prisma: PrismaService, private readonly auth: AdminAuthService) {}

  @Get()
  list() {
    return this.prisma.db.adminUser.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, email: true, role: true, active: true, mustChangePassword: true, createdAt: true } });
  }

  /** Invite: creates the user with a one-time temporary password (shown once) that must be changed. */
  @Post()
  async invite(@CurrentAdmin() admin: AdminUser, @Body() body: unknown) {
    const { email, role } = validate(CreateAdminBody, body);
    if (await this.prisma.db.adminUser.findUnique({ where: { email: email.toLowerCase() } })) throw new ConflictException("that email already has an account");
    const temporaryPassword = randomBytes(12).toString("base64url");
    const user = await this.prisma.db.adminUser.create({ data: { email: email.toLowerCase(), role, passwordHash: await this.auth.hash(temporaryPassword), mustChangePassword: true } });
    await audit(this.prisma.db, admin.id, "user.invite", "AdminUser", user.id, { email: user.email, role });
    return { id: user.id, email: user.email, role, temporaryPassword };
  }

  /** Change role and/or deactivate. Deactivating signs the user out everywhere. */
  @Patch(":id")
  async update(@CurrentAdmin() admin: AdminUser, @Param("id") id: string, @Body() body: unknown) {
    const input = validate(UpdateAdminBody, body);
    if (id === admin.id) throw new BadRequestException("you can't change your own role or deactivate yourself");
    const before = await this.prisma.db.adminUser.findUnique({ where: { id } });
    if (!before) throw new NotFoundException("user not found");
    return this.prisma.db.$transaction(async (tx) => {
      const user = await tx.adminUser.update({ where: { id }, data: input, select: { id: true, email: true, role: true, active: true } });
      if (input.active === false) await tx.session.deleteMany({ where: { userId: id } });
      await audit(tx, admin.id, "user.update", "AdminUser", id, { from: { role: before.role, active: before.active }, to: input });
      return user;
    });
  }
}

/** Audit log viewer: ADMIN only. */
@Public()
@Controller("admin/audit")
@UseGuards(AdminGuard)
@Roles("ADMIN")
export class AdminAuditController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  list() {
    return this.prisma.db.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: 200, include: { user: { select: { email: true } } } });
  }
}
