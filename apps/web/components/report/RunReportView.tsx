"use client";
import type { ReportAttempt, RunReport } from "@frameloop/shared";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { PageHeader } from "./PageHeader";

const SCORE = { green: "text-ok", amber: "text-warn", red: "text-bad" } as const;

function Card({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-card border border-border bg-surface-1 p-4">
      <p className="text-xs uppercase tracking-widest text-text-faint">{label}</p>
      <p className="mt-2 font-mono text-2xl text-text">{value}</p>
      {hint && <p className="mt-1 text-xs text-text-muted">{hint}</p>}
    </div>
  );
}

const attemptText = (list: ReportAttempt[]) =>
  list.length === 0 ? "—" : list.map((a) => (a.status === "succeeded" ? "✓" : a.status === "failed" ? "✗" : "…")).join(" ");

/** Run report (SPEC §9): north-star metric first, then every shot's history. */
export function RunReportView({ projectId }: { projectId: string }) {
  const [r, setR] = useState<RunReport | null>(null);
  useEffect(() => {
    api.report(projectId).then(setR).catch((err) => toast.error((err as Error).message));
  }, [projectId]);
  if (!r) return <div className="h-screen animate-pulse bg-surface-1" aria-label="Loading report" />;
  const t = r.totals;

  return (
    <div className="min-h-screen">
      <PageHeader projectId={projectId} title={r.title} kicker="run report" />
      <main className="mx-auto max-w-6xl space-y-6 p-6">
        <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Card label="Regenerations per accepted shot" value={t.regenerationsPerAcceptedShot?.toFixed(2) ?? "—"} hint="lower is better · 0 = every shot right first time" />
          <Card label="Accepted shots" value={`${t.acceptedShots}/${t.shots}`} hint="green or amber continuity" />
          <Card label="Credits" value={String(t.credits.charged)} hint={`${t.credits.released} released on failures · ${t.credits.held} held`} />
          <Card label="LLM calls" value={String(t.llm.calls)} hint={Object.entries(t.llm.byPurpose).map(([k, v]) => `${k} ${v}`).join(" · ") || "none"} />
        </section>
        <p className="text-sm text-text-muted">
          Jobs: {t.jobs.succeeded} succeeded · {t.jobs.failed} failed · {t.jobs.retries} retries · LLM ${t.llm.costUsd.toFixed(4)} ({t.llm.inputTokens + t.llm.outputTokens} tokens)
        </p>

        <div className="overflow-x-auto rounded-card border border-border">
          <table className="w-full text-left text-sm">
            <thead className="bg-surface-1 text-xs uppercase tracking-widest text-text-faint">
              <tr>
                <th scope="col" className="px-3 py-2">Shot</th>
                <th scope="col" className="px-3 py-2">Action</th>
                <th scope="col" className="px-3 py-2">Keyframe</th>
                <th scope="col" className="px-3 py-2">Video</th>
                <th scope="col" className="px-3 py-2">Continuity history</th>
                <th scope="col" className="px-3 py-2">Fixes</th>
                <th scope="col" className="px-3 py-2">Credits</th>
              </tr>
            </thead>
            <tbody>
              {r.shots.map((s) => (
                <tr key={s.videoNodeId} className="border-t border-border align-top">
                  <td className="px-3 py-2 font-mono text-accent">SH {String(s.index).padStart(2, "0")}</td>
                  <td className="max-w-xs px-3 py-2 text-text-muted">{s.action}</td>
                  <td className="px-3 py-2 font-mono">{attemptText(s.keyframeAttempts)}</td>
                  <td className="px-3 py-2 font-mono" title={s.videoAttempts.map((a) => a.error).filter(Boolean).join("\n")}>{attemptText(s.videoAttempts)}</td>
                  <td className="px-3 py-2">
                    {s.verdicts.length === 0 && <span className="text-text-faint">not checked</span>}
                    {[...s.verdicts].reverse().map((v) => (
                      <span key={v.checkedAt} className={`mr-2 font-mono ${SCORE[v.score]}`} title={v.reason}>{v.score} {v.sameFace.toFixed(1)}</span>
                    ))}
                  </td>
                  <td className="px-3 py-2 font-mono">{s.fixRounds}/2</td>
                  <td className="px-3 py-2 font-mono">{[...s.keyframeAttempts, ...s.videoAttempts].reduce((n, a) => n + a.credits, 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </main>
    </div>
  );
}
