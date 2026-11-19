import { createHmac, randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import { env } from "../env";

export const COOKIE = "fl_admin";
export const SESSION_DAYS = 7;

/** 32 random bytes for the cookie; the DB only ever stores HMAC(SESSION_SECRET, token). */
export const newToken = () => randomBytes(32).toString("base64url");
export function sessionId(token: string): string {
  if (env.SESSION_SECRET.length < 16) throw new Error("SESSION_SECRET must be set (at least 16 characters)");
  return createHmac("sha256", env.SESSION_SECRET).update(token).digest("hex");
}

/** Tiny cookie parser (no extra dependency). */
export function readCookie(req: Request, name = COOKIE): string | null {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

/** httpOnly + Secure + SameSite=Strict (SPEC_ADDENDUM_2 §3.1). Browsers accept Secure on http://localhost. */
export function setSessionCookie(res: Response, token: string, expires: Date) {
  res.cookie(COOKIE, token, { httpOnly: true, secure: true, sameSite: "strict", path: "/", expires });
}
export function clearSessionCookie(res: Response) {
  res.clearCookie(COOKIE, { httpOnly: true, secure: true, sameSite: "strict", path: "/" });
}

export const clientIp = (req: Request) => (req.ip ?? req.socket.remoteAddress ?? "unknown").slice(0, 64);
