/// <reference types="@cloudflare/workers-types" />
/**
 * Admin auth API.
 *   GET  -> { state: "setup" | "login" | "in", email? }
 *   POST { action: "setup", email, password, code }   (only while no admin exists; needs ADMIN_SETUP_CODE)
 *   POST { action: "login", email, password }
 *   POST { action: "password", current, next }        (signed in)
 *   POST { action: "logout" }
 */
import { clearCookie, endSession, hashPassword, ITERATIONS, newSalt, recordFail, same, sameOrigin, sessionEmail, sha256, startSession, tooManyFails, type AuthEnv } from "../../_auth";

const json = (b: unknown, status = 200, extra: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...extra } });
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;
const weak = (p: string) => p.length < 12 ? "Use at least 12 characters." : p.length > 200 ? "Use at most 200 characters." : null;

export const onRequestGet: PagesFunction<AuthEnv> = async ({ request, env }) => {
  const email = await sessionEmail(request, env);
  if (email) return json({ state: "in", email });
  const any = await env.DB.prepare("SELECT 1 AS x FROM admins LIMIT 1").first();
  return json({ state: any ? "login" : "setup" });
};

export const onRequestPost: PagesFunction<AuthEnv> = async ({ request, env }) => {
  if (!sameOrigin(request)) return json({ message: "Not allowed." }, 403);
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const str = (k: string) => (typeof b[k] === "string" ? (b[k] as string) : "");
  const ipKey = `ip:${await sha256(request.headers.get("cf-connecting-ip") ?? "unknown")}`;

  switch (b.action) {
    case "setup": {
      if (await env.DB.prepare("SELECT 1 AS x FROM admins LIMIT 1").first()) return json({ message: "An admin already exists. Sign in instead." }, 409);
      if (!env.ADMIN_SETUP_CODE) return json({ message: "Setup is closed: the setup code isn't configured on the server." }, 503);
      if (await tooManyFails(env, [ipKey])) return json({ message: "Too many tries. Wait 15 minutes." }, 429);
      if (!same(str("code"), env.ADMIN_SETUP_CODE)) { await recordFail(env, [ipKey]); return json({ message: "That setup code is wrong." }, 401); }
      const email = str("email").trim().toLowerCase();
      if (!EMAIL.test(email)) return json({ message: "Enter a valid email." }, 400);
      const w = weak(str("password"));
      if (w) return json({ message: w }, 400);
      const salt = newSalt();
      await env.DB.prepare("INSERT INTO admins (email, pass_hash, salt, iterations) VALUES (?, ?, ?, ?)").bind(email, await hashPassword(str("password"), salt, ITERATIONS), salt, ITERATIONS).run();
      return json({ ok: true }, 200, { "set-cookie": await startSession(env, email) });
    }
    case "login": {
      const email = str("email").trim().toLowerCase();
      const keys = [ipKey, `em:${await sha256(email)}`];
      if (await tooManyFails(env, keys)) return json({ message: "Too many tries. Wait 15 minutes, then try again." }, 429);
      const a = await env.DB.prepare("SELECT pass_hash, salt, iterations FROM admins WHERE email = ?").bind(email).first<{ pass_hash: string; salt: string; iterations: number }>();
      // hash even when the email is unknown, so timing does not reveal which emails are admins
      const h = await hashPassword(str("password"), a?.salt ?? "00000000000000000000000000000000", a?.iterations ?? ITERATIONS);
      const ok = !!a && same(h, a.pass_hash);
      if (!ok) { await recordFail(env, keys); return json({ message: "Email or password is wrong." }, 401); }
      return json({ ok: true }, 200, { "set-cookie": await startSession(env, email) });
    }
    case "password": {
      const email = await sessionEmail(request, env);
      if (!email) return json({ message: "Sign in first." }, 401);
      const keys = [ipKey, `em:${await sha256(email)}`];
      if (await tooManyFails(env, keys)) return json({ message: "Too many tries. Wait 15 minutes." }, 429);
      const a = await env.DB.prepare("SELECT pass_hash, salt, iterations FROM admins WHERE email = ?").bind(email).first<{ pass_hash: string; salt: string; iterations: number }>();
      if (!a || !same(await hashPassword(str("current"), a.salt, a.iterations), a.pass_hash)) { await recordFail(env, keys); return json({ message: "Your current password is wrong." }, 401); }
      const w = weak(str("next"));
      if (w) return json({ message: w }, 400);
      const salt = newSalt();
      await env.DB.batch([
        env.DB.prepare("UPDATE admins SET pass_hash = ?, salt = ?, iterations = ?, updated_at = datetime('now') WHERE email = ?").bind(await hashPassword(str("next"), salt, ITERATIONS), salt, ITERATIONS, email),
        env.DB.prepare("DELETE FROM admin_sessions WHERE email = ?").bind(email), // sign out everywhere
      ]);
      return json({ ok: true }, 200, { "set-cookie": await startSession(env, email) });
    }
    case "logout":
      await endSession(request, env);
      return json({ ok: true }, 200, { "set-cookie": clearCookie });
    default:
      return json({ message: "Unknown action." }, 400);
  }
};
