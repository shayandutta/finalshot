import { Body, Controller, Get, HttpCode, HttpException, HttpStatus, Module, Post, Req, UseGuards } from "@nestjs/common";
import { WaitlistBody } from "@frameloop/shared";
import type { Request } from "express";
import { AdminGuard, Roles } from "../admin/admin.guard";
import { Public } from "../common/public.decorator";
import { validate } from "../common/validate";
import { PrismaService } from "../prisma.service";

/** Per-IP limit for the public form: 5 sign-ups per 10 minutes (in memory; enough for one API instance). */
const WINDOW_MS = 10 * 60_000;
const MAX_PER_WINDOW = 5;
const hits = new Map<string, number[]>();
export function allow(ip: string, now = Date.now()): boolean {
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_PER_WINDOW) { hits.set(ip, recent); return false; }
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 10_000) hits.clear(); // never grows without bound
  return true;
}

/**
 * Early-access waitlist from /launch. Public and unauthenticated. The reply is the same whether the email is new,
 * already listed or caught by the honeypot, so the form can't be used to check who signed up. Emails are never logged.
 */
@Public()
@Controller("public/waitlist")
export class WaitlistController {
  constructor(private readonly prisma: PrismaService) {}

  @Post()
  @HttpCode(200)
  async join(@Body() body: unknown, @Req() req: Request) {
    if (!allow(req.ip ?? "unknown")) throw new HttpException("Too many sign-ups from this network. Try again in a few minutes.", HttpStatus.TOO_MANY_REQUESTS);
    const b = validate(WaitlistBody, body);
    if (b.website) return { ok: true }; // honeypot
    await this.prisma.db.waitlistEntry.upsert({
      where: { email: b.email },
      create: { email: b.email, role: b.role, note: b.note },
      update: {}, // first sign-up wins
    });
    return { ok: true };
  }
}

/** The list, for admins (ADMIN only). */
@Public()
@Controller("admin/waitlist")
@UseGuards(AdminGuard)
@Roles("ADMIN")
export class AdminWaitlistController {
  constructor(private readonly prisma: PrismaService) {}
  @Get() list() { return this.prisma.db.waitlistEntry.findMany({ orderBy: { createdAt: "desc" }, take: 5000 }); }
}

@Module({ controllers: [WaitlistController, AdminWaitlistController] })
export class WaitlistModule {}
