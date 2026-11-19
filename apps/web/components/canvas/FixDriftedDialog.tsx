"use client";
import type { FixPreview } from "@frameloop/shared";
import { ArrowRight, Loader2, Wrench, X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";

/**
 * "Fix drifted shots" (SPEC §6.4): asks the planner for new prompts, shows
 * old -> new + why + cost per red shot, regenerates only after Confirm.
 */
export function FixDriftedDialog({ projectId, onClose, onDone }: { projectId: string; onClose: () => void; onDone: () => Promise<void> }) {
  const [preview, setPreview] = useState<FixPreview | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.fixPreview(projectId).then(setPreview).catch((err) => { toast.error((err as Error).message); onClose(); });
  }, [projectId, onClose]);

  const confirm = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      const res = await api.fixConfirm(projectId, preview.shots.map((s) => ({ keyframeNodeId: s.keyframeNodeId, newPrompt: s.newPrompt })));
      toast.success(`${res.jobIds.length} jobs queued · ~${res.estimatedCredits} credits held`);
      await onDone();
      onClose();
    } catch (err) {
      toast.error((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6" role="dialog" aria-modal="true" aria-labelledby="fix-title" onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-card border border-border bg-surface-1">
        <header className="flex items-center justify-between border-b border-border px-5 py-3">
          <h2 id="fix-title" className="flex items-center gap-2 font-semibold"><Wrench size={16} className="text-accent" /> Fix drifted shots</h2>
          <button onClick={onClose} className="rounded-chip p-1 text-text-muted hover:bg-surface-2" aria-label="Close"><X size={16} /></button>
        </header>

        <div className="flex-1 space-y-3 overflow-y-auto p-5">
          {!preview && <p className="flex items-center gap-2 text-sm text-text-muted"><Loader2 size={15} className="animate-spin" /> Planning fixes…</p>}
          {preview && preview.shots.length === 0 && preview.needsManual.length === 0 && <p className="text-sm text-text-muted">No red shots. Nothing to fix.</p>}
          {preview?.shots.map((s) => (
            <article key={s.videoNodeId} className="space-y-2 rounded-chip border border-border bg-surface-2/50 p-3 text-sm">
              <div className="flex items-center justify-between text-xs">
                <span className="text-bad">{s.reason}</span>
                <span className="font-mono text-text-faint">round {s.round}/2 · ~{s.credits} credits</span>
              </div>
              <p className="text-text-faint line-through decoration-text-faint/60">{s.oldPrompt}</p>
              <p className="flex gap-2 text-text"><ArrowRight size={14} className="mt-0.5 shrink-0 text-accent" aria-hidden />{s.newPrompt}</p>
              <p className="text-xs text-text-muted">{s.why}</p>
            </article>
          ))}
          {preview && preview.needsManual.length > 0 && (
            <div className="rounded-chip border border-bad/40 bg-bad/10 p-3 text-sm text-bad">
              {preview.needsManual.length} shot{preview.needsManual.length > 1 ? "s" : ""} already had 2 automatic fixes and still drift. Edit {preview.needsManual.length > 1 ? "their" : "its"} keyframe by hand.
            </div>
          )}
        </div>

        <footer className="flex items-center justify-between border-t border-border px-5 py-3">
          <span className="font-mono text-sm text-text-muted">{preview ? `~${preview.estimatedCredits} credits` : ""}</span>
          <div className="flex gap-2">
            <button onClick={onClose} className="rounded-chip px-3 py-2 text-sm text-text-muted hover:bg-surface-2">Cancel</button>
            <button disabled={!preview?.shots.length || busy} onClick={() => void confirm()} className="inline-flex items-center gap-1.5 rounded-chip bg-accent px-4 py-2 text-sm font-medium text-accent-fg hover:brightness-110 disabled:opacity-40">
              {busy && <Loader2 size={14} className="animate-spin" />} Regenerate {preview?.shots.length ?? 0} shot{preview?.shots.length === 1 ? "" : "s"}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
