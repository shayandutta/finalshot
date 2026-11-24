"use client";
import { useEffect, useMemo, useState } from "react";

/**
 * finalshot waitlist admin (/admin). Own login (email + password, stored hashed in D1; see functions/_auth.ts).
 * Sign-ups per day, totals by role, a searchable table, CSV export, and an "invited" mark for sending invites.
 */
interface Row { email: string; role: string; note: string; created_at: string; invited_at: string | null }
interface Data { rows: Row[]; total: number; invited: number; byRole: Record<string, number>; byDay: Record<string, number> }

const API = "/api/admin/waitlist";
const ROLE_LABEL: Record<string, string> = { brand: "Brand", creator: "Creator", filmmaker: "Filmmaker", other: "Not said" };
const fmt = (iso: string) => new Date(`${iso.replace(" ", "T")}Z`).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function Dashboard({ email, onSignedOut }: { email: string; onSignedOut: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const [show, setShow] = useState<"all" | "new" | "invited">("all");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setError("");
    const r = await fetch(API, { cache: "no-store" }).catch(() => null);
    if (!r) { setError("Couldn't reach the server. Check your connection and reload."); return; }
    if (r.status === 401) { onSignedOut(); return; }
    if (!r.ok) { setError(`The server answered ${r.status}. Reload to try again.`); return; }
    setData((await r.json()) as Data);
  };
  useEffect(() => { void load(); }, []);

  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (data?.rows ?? []).filter((r) => (show === "all" || (show === "new" ? !r.invited_at : !!r.invited_at)) && (!s || r.email.includes(s) || r.role.includes(s) || r.note.toLowerCase().includes(s)));
  }, [data, q, show]);

  const days = useMemo(() => {
    const out: { day: string; n: number }[] = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10);
      out.push({ day: d, n: data?.byDay[d] ?? 0 });
    }
    return out;
  }, [data]);
  const max = Math.max(1, ...days.map((d) => d.n));

  const mark = async (invited: boolean) => {
    if (!picked.size) return;
    setBusy(true);
    const r = await fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ emails: [...picked], invited }) }).catch(() => null);
    setBusy(false);
    if (!r?.ok) { setError("Couldn't save. Nothing was changed; try again."); return; }
    setPicked(new Set());
    await load();
  };

  const allPicked = rows.length > 0 && rows.every((r) => picked.has(r.email));
  const toggleAll = () => setPicked(allPicked ? new Set() : new Set(rows.map((r) => r.email)));

  return (
    <main className="mx-auto min-h-screen max-w-[1100px] px-4 py-10 text-[#141210] sm:px-8">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-[family-name:var(--display)] text-[40px] font-semibold leading-none tracking-[-0.03em]">Waitlist</h1>
          <p className="mt-2 text-[15px] text-[#57534E]">Everyone who joined on finalshot, newest first.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Account email={email} onSignedOut={onSignedOut} />
          <a href={`${API}?format=csv&only=new`} className="rounded-full bg-[#FF8A1F] px-4 py-2 text-[15px] font-semibold">Download not invited (CSV)</a>
          <a href={`${API}?format=csv`} className="rounded-full bg-[#F4F1EC] px-4 py-2 text-[15px] ring-1 ring-[#ECE7E0]">Download all (CSV)</a>
        </div>
      </header>

      {error && <p role="alert" className="mt-6 rounded-2xl bg-[#FDECEA] px-4 py-3 text-[15px] text-[#B3372B]">{error}</p>}

      {data && (
        <>
          <section className="mt-8 grid gap-4 sm:grid-cols-[repeat(4,minmax(0,1fr))]">
            {[["Signed up", data.total], ["Invited", data.invited], ["Not invited", data.total - data.invited], ["Today", data.byDay[new Date().toISOString().slice(0, 10)] ?? 0]].map(([k, v]) => (
              <div key={k} className="rounded-2xl bg-[#FBF9F6] p-4 ring-1 ring-[#ECE7E0]">
                <p className="text-[14px] text-[#57534E]">{k}</p>
                <p className="mt-1 font-[family-name:var(--display)] text-[32px] font-semibold tabular-nums leading-none">{v}</p>
              </div>
            ))}
          </section>

          <section className="mt-6 grid gap-4 lg:grid-cols-[2fr_1fr]">
            <div className="rounded-2xl bg-white p-4 ring-1 ring-[#ECE7E0]">
              <p className="text-[14px] text-[#57534E]">Sign-ups, last 14 days (UTC)</p>
              <div className="mt-4 flex h-[140px] items-end gap-1.5" role="img" aria-label={days.map((d) => `${d.day}: ${d.n}`).join(", ")}>
                {days.map((d) => (
                  <div key={d.day} className="group relative flex h-full flex-1 flex-col justify-end">
                    <div className="rounded-t-md bg-[#FF8A1F]" style={{ height: `${(d.n / max) * 100}%`, minHeight: d.n ? 4 : 1, opacity: d.n ? 1 : 0.25 }} />
                    <span className="pointer-events-none absolute -top-6 left-1/2 hidden -translate-x-1/2 whitespace-nowrap rounded bg-[#141210] px-1.5 py-0.5 text-[11px] text-white group-hover:block">{d.n}</span>
                  </div>
                ))}
              </div>
              <div className="mt-1.5 flex justify-between text-[12px] text-[#57534E]"><span>{days[0]!.day.slice(5)}</span><span>today</span></div>
            </div>
            <div className="rounded-2xl bg-white p-4 ring-1 ring-[#ECE7E0]">
              <p className="text-[14px] text-[#57534E]">By role</p>
              <ul className="mt-3 space-y-2.5">
                {["brand", "creator", "filmmaker", "other"].map((r) => {
                  const n = data.byRole[r] ?? 0;
                  return (
                    <li key={r}>
                      <div className="flex justify-between text-[15px]"><span>{ROLE_LABEL[r]}</span><span className="tabular-nums">{n}</span></div>
                      <div className="mt-1 h-1.5 rounded-full bg-[#F4F1EC]"><div className="h-full rounded-full bg-[#C2410C]" style={{ width: `${data.total ? (n / data.total) * 100 : 0}%` }} /></div>
                    </li>
                  );
                })}
              </ul>
            </div>
          </section>

          <section className="mt-6 rounded-2xl bg-white ring-1 ring-[#ECE7E0]">
            <div className="flex flex-wrap items-center gap-3 border-b border-[#ECE7E0] p-3">
              <label className="sr-only" htmlFor="q">Search</label>
              <input id="q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search email, role or note" className="h-10 min-w-[220px] flex-1 rounded-full bg-[#F4F1EC] px-4 text-[15px] focus:outline-none focus:ring-2 focus:ring-[#C2410C]/40" />
              <div className="inline-flex rounded-full bg-[#F4F1EC] p-1" role="group" aria-label="Show">
                {([["all", "All"], ["new", "Not invited"], ["invited", "Invited"]] as const).map(([v, l]) => (
                  <button key={v} onClick={() => setShow(v)} aria-pressed={show === v} className={`rounded-full px-3 py-1.5 text-[14px] ${show === v ? "bg-white shadow-sm" : "text-[#57534E]"}`}>{l}</button>
                ))}
              </div>
              <div className="ml-auto flex gap-2">
                <button disabled={!picked.size || busy} onClick={() => void mark(true)} className="rounded-full bg-[#141210] px-4 py-2 text-[14px] text-white disabled:opacity-40">Mark {picked.size || ""} as invited</button>
                <button disabled={!picked.size || busy} onClick={() => void mark(false)} className="rounded-full px-3 py-2 text-[14px] text-[#57534E] ring-1 ring-[#ECE7E0] disabled:opacity-40">Undo invite</button>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[15px]">
                <thead className="text-[13px] text-[#57534E]">
                  <tr>
                    <th className="w-10 p-3"><input type="checkbox" aria-label="Select all shown" checked={allPicked} onChange={toggleAll} /></th>
                    <th className="p-3 font-normal">Email</th>
                    <th className="p-3 font-normal">Role</th>
                    <th className="p-3 font-normal">Signed up</th>
                    <th className="p-3 font-normal">Invited</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.email} className="border-t border-[#F4F1EC]">
                      <td className="p-3"><input type="checkbox" aria-label={`Select ${r.email}`} checked={picked.has(r.email)} onChange={() => setPicked((s) => { const n = new Set(s); if (n.has(r.email)) n.delete(r.email); else n.add(r.email); return n; })} /></td>
                      <td className="p-3">{r.email}{r.note && <span className="block text-[13px] text-[#57534E]">{r.note}</span>}</td>
                      <td className="p-3">{ROLE_LABEL[r.role] ?? r.role}</td>
                      <td className="p-3 tabular-nums text-[#57534E]">{fmt(r.created_at)}</td>
                      <td className="p-3 tabular-nums text-[#57534E]">{r.invited_at ? fmt(r.invited_at) : "Not yet"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {rows.length === 0 && <p className="p-6 text-center text-[15px] text-[#57534E]">{data.total ? "No one matches this search." : "No sign-ups yet. Share the landing page to start the list."}</p>}
            </div>
          </section>
        </>
      )}
      {!data && !error && <p className="mt-10 text-[15px] text-[#57534E]">Loading…</p>}
    </main>
  );
}

/* ───────────── auth ───────────── */

const AUTH = "/api/admin/auth";
type AuthState = { state: "loading" } | { state: "setup" } | { state: "login" } | { state: "in"; email: string } | { state: "error"; message: string };

async function post(body: Record<string, unknown>) {
  const r = await fetch(AUTH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  if (!r) return { ok: false, message: "Couldn't reach the server. Check your connection." };
  const j = (await r.json().catch(() => ({}))) as { message?: string };
  return { ok: r.ok, message: j.message ?? (r.ok ? "" : `The server answered ${r.status}.`) };
}

export default function AdminPage() {
  const [auth, setAuth] = useState<AuthState>({ state: "loading" });
  const check = async () => {
    const r = await fetch(AUTH, { cache: "no-store" }).catch(() => null);
    if (!r?.ok) { setAuth({ state: "error", message: "Couldn't reach the server. Reload to try again." }); return; }
    setAuth((await r.json()) as AuthState);
  };
  useEffect(() => { void check(); }, []);

  if (auth.state === "in") return <Dashboard email={auth.email} onSignedOut={() => void check()} />;
  return (
    <main className="grid min-h-screen place-items-center bg-[#FBF9F6] px-4 text-[#141210]">
      <div className="w-full max-w-[400px] rounded-[24px] bg-white p-6 shadow-[0_18px_50px_-24px_rgba(60,30,0,0.3)] ring-1 ring-black/5">
        <p className="font-[family-name:var(--display)] text-[26px] font-semibold tracking-[-0.02em]">finalshot admin</p>
        {auth.state === "loading" && <p className="mt-4 text-[15px] text-[#57534E]">Loading…</p>}
        {auth.state === "error" && <p role="alert" className="mt-4 text-[15px] text-[#B3372B]">{auth.message}</p>}
        {auth.state === "login" && <LoginForm onDone={() => void check()} />}
        {auth.state === "setup" && <SetupForm onDone={() => void check()} />}
      </div>
    </main>
  );
}

const field = "mt-1 h-11 w-full rounded-xl bg-[#F4F1EC] px-3 text-[15px] ring-1 ring-[#ECE7E0] focus:outline-none focus:ring-2 focus:ring-[#C2410C]/40";

function LoginForm({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form className="mt-5 space-y-3" onSubmit={async (e) => { e.preventDefault(); setBusy(true); const r = await post({ action: "login", email, password }); setBusy(false); if (r.ok) onDone(); else setMsg(r.message); }}>
      <label className="block text-[14px] text-[#57534E]">Email<input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} className={field} /></label>
      <label className="block text-[14px] text-[#57534E]">Password<input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} className={field} /></label>
      {msg && <p role="alert" className="text-[14px] text-[#B3372B]">{msg}</p>}
      <button disabled={busy} className="h-11 w-full rounded-full bg-[#141210] text-[15px] text-white disabled:opacity-50">{busy ? "Signing in…" : "Sign in"}</button>
    </form>
  );
}

function SetupForm({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form className="mt-2 space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      if (password !== again) { setMsg("The two passwords don't match."); return; }
      setBusy(true); const r = await post({ action: "setup", email, password, code }); setBusy(false);
      if (r.ok) onDone(); else setMsg(r.message);
    }}>
      <p className="text-[15px] text-[#57534E]">Create the admin account. This works once; after that, the page only offers sign-in.</p>
      <label className="block text-[14px] text-[#57534E]">Your email<input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} className={field} /></label>
      <label className="block text-[14px] text-[#57534E]">Password (12+ characters)<input type="password" autoComplete="new-password" required minLength={12} value={password} onChange={(e) => setPassword(e.target.value)} className={field} /></label>
      <label className="block text-[14px] text-[#57534E]">Password again<input type="password" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} className={field} /></label>
      <label className="block text-[14px] text-[#57534E]">Setup code<input type="password" autoComplete="off" required value={code} onChange={(e) => setCode(e.target.value)} className={field} /></label>
      {msg && <p role="alert" className="text-[14px] text-[#B3372B]">{msg}</p>}
      <button disabled={busy} className="h-11 w-full rounded-full bg-[#FF8A1F] text-[15px] font-semibold disabled:opacity-50">{busy ? "Creating…" : "Create admin account"}</button>
    </form>
  );
}

function Account({ email, onSignedOut }: { email: string; onSignedOut: () => void }) {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="relative">
      <div className="flex items-center gap-2 text-[14px] text-[#57534E]">
        <span className="hidden sm:inline">{email}</span>
        <button onClick={() => { setOpen((o) => !o); setMsg(""); }} className="rounded-full px-3 py-2 ring-1 ring-[#ECE7E0] hover:bg-[#F4F1EC]">Change password</button>
        <button onClick={async () => { await post({ action: "logout" }); onSignedOut(); }} className="rounded-full px-3 py-2 ring-1 ring-[#ECE7E0] hover:bg-[#F4F1EC]">Sign out</button>
      </div>
      {open && (
        <form className="absolute right-0 top-12 z-10 w-[320px] space-y-3 rounded-2xl bg-white p-4 shadow-xl ring-1 ring-black/5" onSubmit={async (e) => {
          e.preventDefault();
          if (next !== again) { setMsg("The two new passwords don't match."); return; }
          setBusy(true); const r = await post({ action: "password", current, next }); setBusy(false);
          if (r.ok) { setMsg("Password changed. Other devices are signed out."); setCurrent(""); setNext(""); setAgain(""); } else setMsg(r.message);
        }}>
          <label className="block text-[14px] text-[#57534E]">Current password<input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} className={field} /></label>
          <label className="block text-[14px] text-[#57534E]">New password (12+ characters)<input type="password" autoComplete="new-password" required minLength={12} value={next} onChange={(e) => setNext(e.target.value)} className={field} /></label>
          <label className="block text-[14px] text-[#57534E]">New password again<input type="password" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} className={field} /></label>
          {msg && <p role="status" className="text-[14px] text-[#57534E]">{msg}</p>}
          <button disabled={busy} className="h-10 w-full rounded-full bg-[#141210] text-[14px] text-white disabled:opacity-50">{busy ? "Saving…" : "Change password"}</button>
        </form>
      )}
    </div>
  );
}
