/// <reference types="@cloudflare/workers-types" />
/**
 * Admin login for the waitlist admin. One-time setup needs ADMIN_SETUP_CODE (a Pages secret only the owner knows)
 * and closes for good once an admin exists. Passwords: PBKDF2-SHA256 with a per-user salt; only the hash is stored.
 * Sessions: 32 random bytes in an HttpOnly, Secure, SameSite=Strict cookie; the DB keeps only its SHA-256.
 * Failed logins: 5 per 15 minutes per IP and per email. Nothing here logs a password, a token or an email.
 */
export interface AuthEnv { DB: D1Database; ADMIN_SETUP_CODE?: string }

export const COOKIE = "ot_admin";
const SESSION_MS = 7 * 86400_000;
export const ITERATIONS = 100_000; // Workers caps PBKDF2 at 100k
const enc = new TextEncoder();
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (s: string) => new Uint8Array(s.match(/../g)!.map((h) => parseInt(h, 16)));
export const sha256 = async (s: string) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));

export async function hashPassword(password: string, saltHex: string, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: unhex(saltHex), iterations }, key, 256));
}
export const newSalt = () => hex(crypto.getRandomValues(new Uint8Array(16)));

/** constant-time string compare */
export function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const cookieOf = (req: Request) => (req.headers.get("cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);

/** The signed-in admin's email, or null. */
export async function sessionEmail(req: Request, env: AuthEnv): Promise<string | null> {
  const t = cookieOf(req);
  if (!t || !/^[0-9a-f]{64}$/.test(t)) return null;
  const row = await env.DB.prepare("SELECT email, expires_at FROM admin_sessions WHERE token_hash = ?").bind(await sha256(t)).first<{ email: string; expires_at: number }>();
  if (!row || row.expires_at < Date.now()) return null;
  return row.email;
}

export async function startSession(env: AuthEnv, email: string): Promise<string> {
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at < ?").bind(Date.now()),
    env.DB.prepare("INSERT INTO admin_sessions (token_hash, email, expires_at) VALUES (?, ?, ?)").bind(await sha256(token), email, Date.now() + SESSION_MS),
  ]);
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_MS / 1000}`;
}
export const clearCookie = `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
export async function endSession(req: Request, env: AuthEnv) {
  const t = cookieOf(req);
  if (t) await env.DB.prepare("DELETE FROM admin_sessions WHERE token_hash = ?").bind(await sha256(t)).run();
}

/** true when the key has 5+ failures in the last 15 minutes */
export async function tooManyFails(env: AuthEnv, keys: string[]): Promise<boolean> {
  const since = Date.now() - 15 * 60_000;
  await env.DB.prepare("DELETE FROM admin_fails WHERE at < ?").bind(since).run();
  for (const k of keys) {
    const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM admin_fails WHERE key = ? AND at >= ?").bind(k, since).first<{ n: number }>();
    if ((r?.n ?? 0) >= 5) return true;
  }
  return false;
}
export async function recordFail(env: AuthEnv, keys: string[]) {
  await env.DB.batch(keys.map((k) => env.DB.prepare("INSERT INTO admin_fails (key, at) VALUES (?, ?)").bind(k, Date.now())));
}

/** POSTs must come from our own pages (with SameSite=Strict this is belt and braces). */
export function sameOrigin(req: Request): boolean {
  const o = req.headers.get("origin");
  return !o || o === new URL(req.url).origin;
}
