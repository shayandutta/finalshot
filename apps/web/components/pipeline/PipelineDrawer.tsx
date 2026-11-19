"use client";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { PipelineRail } from "./PipelineRail";

type Data = Awaited<ReturnType<typeof api.pipeline>>;

/** In-app Pipeline drawer (SPEC_ADDENDUM_2 §4.4): the same rail + log, plus durations, retries and free-tier usage. */
export function PipelineDrawer({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  useEffect(() => {
    const load = () => api.pipeline(projectId).then(setData).catch(() => undefined);
    void load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [projectId]);
  const s = data?.stats;
  const stat = (label: string, value: string | number) => <div className="rounded-lg border border-[var(--border)] p-3"><p className="label text-[10px] text-text-muted">{label}</p><p className="mt-1 font-mono text-lg">{value}</p></div>;

  return (
    <aside role="dialog" aria-label="Pipeline" className="glass-3 fixed inset-y-0 right-0 z-50 w-full max-w-xl overflow-y-auto p-6" onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <div className="mb-6 flex items-center justify-between"><h2 className="display text-3xl">Pipeline</h2><button onClick={onClose} aria-label="Close" className="pill pill-glass h-8"><X size={14} /></button></div>
      {data && !data.runId && <p className="text-text-muted">No run yet. Generate something and its steps appear here.</p>}
      {s && (
        <div className="mb-6 grid grid-cols-3 gap-2">
          {stat("Elapsed", `${Math.floor(s.elapsedSec / 60)}m ${s.elapsedSec % 60}s`)}
          {stat("Retries", s.retries)}
          {stat("Gemini calls", s.llmCalls)}
          {stat("Kaggle minutes", s.kaggleMinutes)}
          {stat("CF images", s.cloudflareImages)}
          {stat("Stages", Object.keys(s.stages).length)}
        </div>
      )}
      {data?.runId && <PipelineRail events={data.events} compact />}
    </aside>
  );
}
