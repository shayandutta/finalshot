"use client";
import { Check, RefreshCw, X } from "lucide-react";
import { useState } from "react";
import type { ApiNode } from "@/lib/types";
import { ContinuityBadge } from "../ContinuityBadge";

const Mark = ({ ok, label }: { ok?: boolean; label: string }) =>
  ok === undefined ? null : (
    <span className={`inline-flex items-center gap-1 ${ok ? "text-ok" : "text-bad"}`}>
      {ok ? <Check size={13} aria-hidden /> : <X size={13} aria-hidden />} {label}
    </span>
  );

/** Inspector section for shot videos: verdict, details, the two judged frames, re-check. */
export function ContinuityPanel({ node, onRecheck }: { node: ApiNode; onRecheck: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const c = node.continuity;
  return (
    <section className="space-y-3 rounded-chip border border-border bg-surface-2/50 p-3">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-medium uppercase tracking-widest text-text-faint">Continuity</h3>
        <ContinuityBadge node={node} size="md" />
      </div>
      {c && (
        <>
          <p className="text-sm text-text">{c.reason}</p>
          <div className="flex flex-wrap gap-3 text-xs text-text-muted">
            {c.sameFace !== undefined && <span className="font-mono">face {c.sameFace.toFixed(1)}/10</span>}
            <Mark ok={c.outfitMatches} label="outfit" />
            <Mark ok={c.settingConsistent} label="setting" />
          </div>
          {c.frameUrls && (
            <div className="grid grid-cols-2 gap-2">
              {c.frameUrls.map((url, i) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={url} src={url} alt={`Judged frame ${i + 1}`} className="aspect-[832/480] w-full rounded-chip border border-border object-cover" />
              ))}
            </div>
          )}
        </>
      )}
      {!c && !node.continuityJob && <p className="text-sm text-text-faint">Not checked yet. Shots are checked automatically after they generate.</p>}
      <button
        disabled={busy || !node.outputUrl || !!node.continuityJob}
        onClick={async () => { setBusy(true); try { await onRecheck(); } finally { setBusy(false); } }}
        className="inline-flex items-center gap-1.5 rounded-chip border border-border px-3 py-1.5 text-xs font-medium text-text-muted hover:bg-surface-2 disabled:opacity-40"
      >
        <RefreshCw size={13} /> Re-check
      </button>
    </section>
  );
}
