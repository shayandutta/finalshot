"use client";
import { Clapperboard, Check, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { playVideo } from "@/lib/playVideo";

type Takes = Awaited<ReturnType<typeof api.clipTakes>>;

/**
 * "Retake clip" on a storyboard tile, once the film exists: a new take of this shot's video only (the approved
 * keyframe stays; new seed + an optional note for the Wan prompt). Takes sit side by side; "Use this take" puts it
 * in the film, which re-assembles and re-finishes from the stored clips (no other clip re-renders).
 */
export function ClipTakes({ videoId, videoStatus, filmExists, order, ratio, onChanged }: { videoId: string; videoStatus: string; filmExists: boolean; order: number; ratio: string; onChanged: () => void }) {
  const [data, setData] = useState<Takes | null>(null);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { api.clipTakes(videoId).then(setData).catch(() => setData(null)); }, [videoId]);
  useEffect(() => { if (filmExists) load(); }, [filmExists, videoStatus, load]);
  if (!filmExists || !data) return null;

  const usd = data.estimate.clipUsd;
  const retake = async () => {
    setBusy(true);
    try {
      await api.retakeClip(videoId, note.trim() || undefined);
      toast.success(`Shot ${order}: new take on the way. Pick the one you want when it's done.`);
      setOpen(false); setNote("");
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); onChanged(); load(); }
  };
  const pick = async (jobId: string) => {
    setBusy(true);
    try {
      const r = await api.pickTake(videoId, jobId);
      toast.success(r.filmQueued ? `Shot ${order}: take picked; the film is being re-cut and re-finished` : `Shot ${order}: take picked; the film already uses it`);
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); onChanged(); load(); }
  };

  return (
    <div className="space-y-2 border-t border-line p-3" aria-label={`Clip takes for shot ${order}`}>
      {data.takes.length > 1 && (
        <div className="grid grid-cols-2 gap-2">
          {data.takes.slice(0, 2).map((t, i) => (
            <figure key={t.jobId} className={`overflow-hidden rounded-[8px] border ${t.current ? "border-saffron/60" : "border-line"}`}>
              <div className="bg-kohl" style={{ aspectRatio: ratio }}>
                {t.outputUrl && <video src={t.outputUrl} muted loop playsInline preload="metadata" className="h-full w-full object-cover" onMouseEnter={(e) => playVideo(e.currentTarget)} onMouseLeave={(e) => e.currentTarget.pause()} />}
              </div>
              <figcaption className="space-y-1 p-2 text-[11px] text-smoke">
                <p>{i === 0 ? "Newest take" : "Earlier take"}{t.note ? `: “${t.note}”` : ""}</p>
                {t.current && !data.filmStale
                  ? <p className="inline-flex items-center gap-1 text-saffron"><Check size={11} aria-hidden /> In the film</p>
                  : <button disabled={busy} onClick={() => void pick(t.jobId)} className="h-7 rounded-[6px] bg-bone px-2 text-[11px] font-medium text-kohl disabled:opacity-40">Use this take</button>}
              </figcaption>
            </figure>
          ))}
        </div>
      )}
      {open ? (
        <div className="space-y-2">
          <input aria-label="Note for the new take" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional note for this take (e.g. slower walk, no head turn)"
            className="h-8 w-full rounded-[6px] border border-line bg-kohl px-2 text-[12px]" />
          <div className="flex items-center gap-2">
            <button disabled={busy || !data.canRetake} onClick={() => void retake()} className="inline-flex h-8 items-center gap-1 rounded-[6px] bg-bone px-2.5 text-[12px] font-medium text-kohl disabled:opacity-40">
              <Clapperboard size={12} aria-hidden /> Make the new take
            </button>
            <button onClick={() => setOpen(false)} className="text-[12px] text-smoke hover:text-bone">Cancel</button>
          </div>
        </div>
      ) : (
        <button disabled={busy || !data.canRetake} onClick={() => setOpen(true)} title={data.blocked ?? "Keeps the approved keyframe; renders a new take of this clip only, then re-cuts the film with the take you pick"}
          className="inline-flex h-8 items-center gap-1 rounded-[6px] border border-line-strong px-2.5 text-[12px] hover:bg-ink-2 disabled:opacity-40">
          <RotateCcw size={12} aria-hidden /> Retake clip · ~${usd.toFixed(2)} (1 clip + re-finish)
        </button>
      )}
      {data.blocked && !busy && <p className="text-[11px] text-smoke">{data.blocked}</p>}
    </div>
  );
}
