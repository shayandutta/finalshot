import { Body, Controller, Get, HttpCode, Post, Req, Res, UseGuards } from "@nestjs/common";
import { ChangePasswordBody, LoginBody, type AdminMe } from "@frameloop/shared";
import type { AdminUser } from "@frameloop/db";
import type { Request, Response } from "express";
import { Public } from "../common/public.decorator";
import { validate } from "../common/validate";
import { AdminGuard, AllowPasswordPending, CurrentAdmin, type AdminRequest } from "./admin.guard";
import { AdminAuthService } from "./auth.service";
import { clearSessionCookie, clientIp, setSessionCookie } from "./session";

const me = (u: AdminUser): AdminMe => ({ id: u.id, email: u.email, role: u.role, mustChangePassword: u.mustChangePassword });

/** Admin auth. @Public skips the dev-token guard; admin routes use the session cookie instead. */
@Public()
@Controller("admin/auth")
export class AdminAuthController {
  constructor(private readonly auth: AdminAuthService) {}

  @Post("login")
  @HttpCode(200)
  async login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { email, password } = validate(LoginBody, body);
    const { token, expiresAt, user } = await this.auth.login(email, password, clientIp(req), req.headers["user-agent"]);
    setSessionCookie(res, token, expiresAt);
    return me(user);
  }

  @Get("me")
  @UseGuards(AdminGuard)
  @AllowPasswordPending()
  me(@CurrentAdmin() admin: AdminUser) {
    return me(admin);
  }

  @Post("change-password")
  @HttpCode(200)
  @UseGuards(AdminGuard)
  @AllowPasswordPending()
  async changePassword(@CurrentAdmin() admin: AdminUser, @Req() req: AdminRequest, @Body() body: unknown) {
    const { currentPassword, newPassword } = validate(ChangePasswordBody, body);
    await this.auth.changePassword(admin.id, currentPassword, newPassword, req.sessionId);
    return { ok: true };
  }

  @Post("logout")
  @HttpCode(200)
  @UseGuards(AdminGuard)
  @AllowPasswordPending()
  async logout(@Req() req: AdminRequest, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(req.sessionId);
    clearSessionCookie(res);
    return { ok: true };
  }

  @Post("logout-all")
  @HttpCode(200)
  @UseGuards(AdminGuard)
  @AllowPasswordPending()
  async logoutAll(@CurrentAdmin() admin: AdminUser, @Res({ passthrough: true }) res: Response) {
    await this.auth.logoutAll(admin.id);
    clearSessionCookie(res);
    return { ok: true };
  }
}
