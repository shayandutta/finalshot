/// <reference types="@cloudflare/workers-types" />
/**
 * POST /api/waitlist on Cloudflare Pages (D1 binding DB). Same rules as the app's /public/waitlist:
 * a valid email, role one of brand|creator|filmmaker|other, a honeypot field, 5 sign-ups per IP per 10 minutes
 * (the IP is stored only as a salted hash), and the same reply for new, duplicate or honeypot sign-ups.
 * Emails are never logged.
 */
interface Env { DB: D1Database; IP_SALT?: string }

const ROLES = new Set(["brand", "creator", "filmmaker", "other"]);
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function sha256(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  let body: Record<string, unknown>;
  try { body = (await request.json()) as Record<string, unknown>; } catch { return json({ message: "invalid input" }, 400); }

  const ipHash = await sha256(`${env.IP_SALT ?? "finalshot"}:${request.headers.get("cf-connecting-ip") ?? "unknown"}`);
  const now = Date.now();
  await env.DB.prepare("DELETE FROM waitlist_hits WHERE at < ?").bind(now - 10 * 60_000).run();
  const hits = await env.DB.prepare("SELECT COUNT(*) AS n FROM waitlist_hits WHERE ip_hash = ?").bind(ipHash).first<{ n: number }>();
  if ((hits?.n ?? 0) >= 5) return json({ message: "Too many sign-ups from this network. Try again in a few minutes." }, 429);
  await env.DB.prepare("INSERT INTO waitlist_hits (ip_hash, at) VALUES (?, ?)").bind(ipHash, now).run();

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (email.length > 254 || !EMAIL.test(email)) return json({ message: "invalid input", issues: [{ path: "email", message: "enter a valid email" }] }, 400);
  if (typeof body.website === "string" && body.website) return json({ ok: true }); // honeypot
  const role = typeof body.role === "string" && ROLES.has(body.role) ? body.role : "other";
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";

  await env.DB.prepare("INSERT OR IGNORE INTO waitlist (email, role, note) VALUES (?, ?, ?)").bind(email, role, note).run();
  return json({ ok: true });
};
