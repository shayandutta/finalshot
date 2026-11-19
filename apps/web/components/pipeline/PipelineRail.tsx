"use client";
import { RAIL, railFor, type PublicPipelineEvent } from "@frameloop/shared";
import { RefreshCw } from "lucide-react";

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

/**
 * The glass pipeline rail + monospace log (SPEC_ADDENDUM_2 §4.3). Shared by the
 * public landing section and the in-app Pipeline drawer. Pure: it only draws
 * the events it is given.
 */
export function PipelineRail({ events, compact = false }: { events: PublicPipelineEvent[]; compact?: boolean }) {
  const start = events[0] ? Date.parse(events[0].ts) : 0;
  const latest = events.at(-1);
  const active = latest ? railFor(latest.stage) : -1;
  const reached = events.reduce((m, e) => Math.max(m, railFor(e.stage)), -1);
  const finished = events.some((e) => e.stage === "done");

  return (
    <div>
      <ol className={`flex ${compact ? "flex-col gap-2" : "flex-col gap-3 md:flex-row md:items-start md:gap-0"}`} aria-label="Pipeline stages">
        {RAIL.map((pill, i) => {
          const mine = events.filter((e) => railFor(e.stage) === i);
          const thumb = [...mine].reverse().find((e) => e.thumbUrl)?.thumbUrl;
          const problem = [...mine].reverse().find((e) => e.status === "failed" || e.continuity?.score === "red" || e.stage === "fix" || e.stage === "waiting_quota");
          const state = finished || i < reached ? "done" : i === active ? "active" : i <= reached ? "done" : "todo";
          return (
            <li key={pill.id} className="flex flex-1 items-center gap-2 md:flex-col md:items-stretch">
              <div className="flex items-center gap-2 md:w-full">
                <span className={`pill h-9 shrink-0 text-sm ${state === "active" ? "pill-solid" : "pill-glass"} ${state === "todo" ? "opacity-40" : ""}`} aria-current={state === "active" ? "step" : undefined}>
                  {state === "active" && <span className="live-dot inline-block h-1.5 w-1.5 rounded-full bg-[var(--live)]" aria-hidden />}
                  {pill.label}
                  {problem && <RefreshCw size={12} className="text-warn" aria-label="retried" />}
                </span>
                {!compact && i < RAIL.length - 1 && <span aria-hidden className={`hidden h-px flex-1 md:block ${i < reached || finished ? "bg-[var(--text)]/60" : "bg-[var(--border)]"}`} />}
              </div>
              {(thumb || problem) && !compact && (
                <div className="mt-2 hidden max-w-[150px] md:block">
                  {thumb && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={thumb} alt={`${pill.label} output`} className="aspect-video w-full rounded-md border border-[var(--border)] object-cover" />
                  )}
                  {problem && <p className="mt-1 text-[11px] leading-snug text-warn">{problem.continuity?.reason ?? problem.message ?? problem.status}</p>}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <div className={`mt-6 overflow-y-auto rounded-xl border border-[var(--border)] bg-black/40 p-4 font-mono text-[12px] leading-relaxed ${compact ? "max-h-[50vh]" : "max-h-72"}`} aria-live="polite">
        {events.length === 0 && <p className="text-text-muted">--:--:-- waiting for the first step…</p>}
        {events.map((e, i) => (
          <p key={i} className={e.status === "failed" || e.continuity?.score === "red" ? "text-bad" : e.stage === "waiting_quota" ? "text-warn" : "text-text-muted"}>
            <span className="text-[var(--text-dim)]">{clock(Date.parse(e.ts) - start)}</span> <span className="text-[var(--text)]">{e.stage.replace("_", " ")}</span> {e.label}
            {e.continuity ? ` · ${e.continuity.score} · ${e.continuity.reason}` : ""}{e.message ? ` · ${e.message}` : ""}
          </p>
        ))}
      </div>
    </div>
  );
}
