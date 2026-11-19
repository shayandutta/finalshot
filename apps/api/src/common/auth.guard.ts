import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { DEV_USER_ID } from "@frameloop/db";
import { timingSafeEqual } from "node:crypto";
import type { Request } from "express";
import { env } from "../env";
import { IS_PUBLIC } from "./public.decorator";

export type AuthedRequest = Request & { userId: string };

/**
 * Single dev user (SPEC §2): every request must send
 * `Authorization: Bearer <DEV_API_TOKEN>`. Real auth can replace this
 * later; everything downstream already works with req.userId.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    // EventSource (SSE) cannot set headers, so a ?token= query param is also accepted.
    const header = req.headers.authorization?.replace(/^Bearer /, "");
    const token = header ?? (typeof req.query.token === "string" ? req.query.token : "");
    if (!safeEqual(token, env.DEV_API_TOKEN)) throw new UnauthorizedException("missing or invalid API token");

    req.userId = DEV_USER_ID;
    return true;
  }
}

/** Constant-time comparison, so response timing does not leak the token. */
function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
