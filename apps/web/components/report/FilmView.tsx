"use client";
import type { RunReport } from "@frameloop/shared";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { PageHeader } from "./PageHeader";
import { playVideo } from "@/lib/playVideo";

const TICK = { green: "bg-ok", amber: "bg-warn", red: "bg-bad" } as const;
const timecode = (s: number) => `00:${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** The finished film plus a strip of its shots; click a shot to jump there. */
export function FilmView({ projectId }: { projectId: string }) {
  const [report, setReport] = useState<RunReport | null>(null);
  const player = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    api.report(projectId).then(setReport).catch((err) => toast.error((err as Error).message));
  }, [projectId]);

  if (!report) return <div className="h-screen animate-pulse bg-surface-1" aria-label="Loading film" />;
  const starts = report.shots.map((_, i) => report.shots.slice(0, i).reduce((t, s) => t + s.durationSec, 0));

  return (
    <div className="min-h-screen">
      <PageHeader projectId={projectId} title={report.title} kicker="film" />
      <main className="mx-auto max-w-5xl space-y-6 p-6">
        <div className="aspect-[832/480] overflow-hidden rounded-card border border-border bg-kohl">
          {report.film?.url ? (
            <video ref={player} src={report.film.url} controls playsInline className="h-full w-full" />
          ) : (
            <div className="flex h-full items-center justify-center text-center text-text-muted">
              <p>Not assembled yet. Use <span className="text-text">Assemble film</span> on the canvas.</p>
            </div>
          )}
        </div>

        <ol className="flex gap-3 overflow-x-auto pb-2" aria-label="Shots">
          {report.shots.map((shot, i) => (
            <li key={shot.videoNodeId} className="w-44 shrink-0">
              <button
                onClick={() => { if (player.current) { player.current.currentTime = starts[i]!; playVideo(player.current); } }}
                className="w-full rounded-chip border border-border bg-surface-1 p-2 text-left hover:border-accent"
              >
                <div className={`mb-2 h-1 rounded-full ${shot.current ? TICK[shot.current.score] : "bg-border"}`} title={shot.current?.reason ?? "not checked"} />
                <div className="flex items-center justify-between font-mono text-[11px] text-text-faint">
                  <span className="text-accent">SH {String(shot.index).padStart(2, "0")}</span>
                  <span>{timecode(starts[i]!)}</span>
                </div>
                <p className="mt-1 line-clamp-2 text-xs text-text-muted">{shot.action}</p>
              </button>
              <Link href={`/projects/${projectId}?node=${shot.videoNodeId}`} className="mt-1 block text-[11px] text-text-faint hover:text-text">Open on canvas</Link>
            </li>
          ))}
        </ol>
      </main>
    </div>
  );
}
