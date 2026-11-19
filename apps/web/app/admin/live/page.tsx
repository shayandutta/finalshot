"use client";
import type { LiveStatus } from "@frameloop/shared";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AdminShell, input } from "@/components/admin/AdminShell";
import { API_URL } from "@/lib/api";
import { adminApi } from "@/lib/adminApi";

interface Run { runId: string; title: string; showcase: boolean; startedAt: string; lastAt: string; events: number; done: boolean }

/** Live pipeline control (SPEC_ADDENDUM_2 §3.4/§4): start a showcase run, see its status, manage recorded replays. */
export default function LiveAdmin() {
  const [projects, setProjects] = useState<{ id: string; title: string; showcase: boolean }[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [status, setStatus] = useState<LiveStatus | null>(null);
  const [pick, setPick] = useState("");
  const load = useCallback(async () => {
    try {
      const [p, r, s] = await Promise.all([adminApi.liveProjects(), adminApi.liveRuns(), fetch(`${API_URL}/public/live/status`).then((x) => x.json())]);
      setProjects(p); setRuns(r); setStatus(s);
    } catch (e) { toast.error((e as Error).message); }
  }, []);
  useEffect(() => { void load(); const t = setInterval(load, 10_000); return () => clearInterval(t); }, [load]);

  return (
    <AdminShell title="Live pipeline">
      <p className="text-sm text-text-muted">
        Public section is showing: <b className="text-[var(--text)]">{status?.mode === "live" ? `LIVE · ${status.title}` : status?.mode === "replay" ? `replay of "${status.title}"` : "the empty state (nothing recorded yet)"}</b>
      </p>
      <form className="mt-6 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); adminApi.startLive(pick).then((r) => { toast.success(`Showcase run started · ${r.jobIds.length} jobs`); void load(); }).catch((err) => toast.error((err as Error).message)); }}>
        <select required aria-label="Project" value={pick} onChange={(e) => setPick(e.target.value)} className={`${input} max-w-sm`}>
          <option value="">Choose a project…</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.title}{p.showcase ? " (current showcase)" : ""}</option>)}
        </select>
        <button className="pill pill-solid">Start showcase run ↗</button>
      </form>
      <p className="mt-2 text-xs text-text-muted">Marks it as the only public showcase project and generates everything not yet up to date. Visitors watch it live on the landing page.</p>

      <h2 className="display mt-14 text-3xl">Recorded runs</h2>
      <table className="mt-4 w-full text-left text-sm">
        <thead className="label text-[10px] text-text-muted"><tr><th className="py-2">Project</th><th>Started</th><th>Events</th><th>State</th><th /></tr></thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.runId} className="border-t border-[var(--border)]">
              <td className="py-2">{r.title}{r.showcase && <span className="ml-2 text-xs text-text-muted">showcase</span>}</td>
              <td className="font-mono text-xs">{new Date(r.startedAt).toLocaleString()}</td>
              <td className="font-mono text-xs">{r.events}</td>
              <td className="text-xs">{r.done ? "finished" : "in progress / idle"}</td>
              <td className="text-right"><button onClick={() => adminApi.deleteRun(r.runId).then(load)} className="pill pill-glass h-8 text-xs text-bad">Delete</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </AdminShell>
  );
}
