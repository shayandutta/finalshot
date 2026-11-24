/// <reference types="@cloudflare/workers-types" />
/**
 * Admin waitlist API (behind Cloudflare Access, verified in code: see ../../_access.ts).
 *   GET                         -> { rows, total, byRole, byDay }
 *   GET ?format=csv[&only=new]  -> CSV download (only=new: not invited yet)
 *   POST { emails: [], invited: true|false } -> marks / unmarks as invited
 */
import { accessEmail, type AccessEnv } from "../../_access";

interface Env extends AccessEnv { DB: D1Database }
interface Row { email: string; role: string; note: string; created_at: string; invited_at: string | null }

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const csvCell = (v: string | null) => { const s = v ?? ""; return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : s; };

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  if (!(await accessEmail(request, env))) return json({ message: "Sign in through Cloudflare Access to see the waitlist." }, 401);
  const url = new URL(request.url);
  const onlyNew = url.searchParams.get("only") === "new";
  const { results } = await env.DB.prepare(`SELECT email, role, note, created_at, invited_at FROM waitlist ${onlyNew ? "WHERE invited_at IS NULL" : ""} ORDER BY created_at DESC`).all<Row>();
  if (url.searchParams.get("format") === "csv") {
    const body = ["email,role,note,signed_up_utc,invited_utc", ...results.map((r) => [r.email, r.role, r.note, r.created_at, r.invited_at].map(csvCell).join(","))].join("\n");
    const day = new Date().toISOString().slice(0, 10);
    return new Response(body, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="onlytake-waitlist-${onlyNew ? "not-invited-" : ""}${day}.csv"`, "cache-control": "no-store" } });
  }
  const byRole: Record<string, number> = {};
  const byDay: Record<string, number> = {};
  for (const r of results) { byRole[r.role] = (byRole[r.role] ?? 0) + 1; const d = r.created_at.slice(0, 10); byDay[d] = (byDay[d] ?? 0) + 1; }
  return json({ rows: results, total: results.length, invited: results.filter((r) => r.invited_at).length, byRole, byDay });
};

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (!(await accessEmail(request, env))) return json({ message: "Sign in through Cloudflare Access." }, 401);
  const b = (await request.json().catch(() => null)) as { emails?: unknown; invited?: unknown } | null;
  const emails = Array.isArray(b?.emails) ? b!.emails.filter((e): e is string => typeof e === "string").slice(0, 5000) : [];
  if (!emails.length || typeof b?.invited !== "boolean") return json({ message: "Send emails[] and invited: true or false." }, 400);
  const stmt = env.DB.prepare(`UPDATE waitlist SET invited_at = ${b.invited ? "datetime('now')" : "NULL"} WHERE email = ?`);
  await env.DB.batch(emails.map((e) => stmt.bind(e.toLowerCase())));
  return json({ ok: true, updated: emails.length });
};
