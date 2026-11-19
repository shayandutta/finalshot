import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException, createParamDecorator } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { AdminRole, AdminUser } from "@frameloop/db";
import type { Request } from "express";
import { PrismaService } from "../prisma.service";
import { readCookie, sessionId } from "./session";

export const ROLES = "adminRoles";
export const ALLOW_PENDING = "allowPasswordChangePending";
/** Restrict an admin route to roles (default: any signed-in admin). */
export const Roles = (...roles: AdminRole[]) => SetMetadata(ROLES, roles);
/** Routes still reachable while a password change is required (me, change-password, logout). */
export const AllowPasswordPending = () => SetMetadata(ALLOW_PENDING, true);

export type AdminRequest = Request & { admin: AdminUser; sessionId: string };
export const CurrentAdmin = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AdminRequest>().admin);

/**
 * Every admin API route is checked here, on the server (never only in the UI):
 * valid unexpired session -> active user -> password changed -> role allowed.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService, private readonly reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AdminRequest>();
    const token = readCookie(req);
    if (!token) throw new UnauthorizedException("sign in required");

    const id = sessionId(token);
    const session = await this.prisma.db.session.findUnique({ where: { id }, include: { user: true } });
    if (!session || session.expiresAt < new Date() || !session.user.active) throw new UnauthorizedException("session expired, sign in again");

    const allowPending = this.reflector.getAllAndOverride<boolean>(ALLOW_PENDING, [ctx.getHandler(), ctx.getClass()]);
    if (session.user.mustChangePassword && !allowPending) throw new ForbiddenException("change your password first");

    const roles = this.reflector.getAllAndOverride<AdminRole[] | undefined>(ROLES, [ctx.getHandler(), ctx.getClass()]);
    if (roles && !roles.includes(session.user.role)) throw new ForbiddenException("not allowed for your role");

    req.admin = session.user;
    req.sessionId = id;
    return true;
  }
}
