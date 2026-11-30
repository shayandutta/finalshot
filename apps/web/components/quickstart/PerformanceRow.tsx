"use client";
import { performanceUsd, PERFORMANCE_LIMITS, setShotPerformance, type PerformanceClip, type ShotList } from "@frameloop/shared";
import { Clapperboard, X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, type PerformanceOptions, type UserAssetView } from "@/lib/api";
import { useTrimPicker } from "./chat/TrimPicker";

type Shot = ShotList["shots"][number];
const input = "rounded-chip border border-border bg-surface-2 px-2 py-1 text-xs text-text focus:border-accent focus:outline-none";

/** One availability read per page (every card asks the same question). */
let options: Promise<PerformanceOptions> | null = null;
const performanceOptions = () => (options ??= api.performanceOptions().catch((e) => { options = null; throw e; }));

/**
 * Gap #20 (Leftovers L2): "Use my performance" on a shot. One of the user's own consented videos drives the shot's
 * character (Kling 3 Motion Control on its approved keyframe); in / out through the composer's trim picker (2-10 s).
 * Saved through PUT / DELETE /quickstart/sessions/:id/shots/:shotId/performance (the server checks ownership, consent
 * and length), then mirrored into the card's draft so a later "Save" keeps it. Shows the extra cost. Hidden when the
 * server reports it off (PERFORMANCE_TRANSFER not 1, or no FAL_KEY), unless the shot already carries a clip. Minimal,
 * in the "Add your voice" row style; the owner reviews the UI.
 */
export function PerformanceRow({ sessionId, shot, list, onListChange }: { sessionId: string; shot: Shot; list: ShotList; onListChange: (next: ShotList) => void }) {
  const [opts, setOpts] = useState<PerformanceOptions | null>(null);
  const [videos, setVideos] = useState<UserAssetView[] | null>(null);
  const [busy, setBusy] = useState(false);
  const { picker, ask } = useTrimPicker();
  const clip = (shot.spec as { performance?: PerformanceClip } | undefined)?.performance;
  useEffect(() => { let live = true; performanceOptions().then((o) => { if (live) setOpts(o); }).catch(() => undefined); return () => { live = false; }; }, []);
  if (!clip && !opts?.available) return null;
  const sec = clip ? Math.min(clip.outSec - clip.inSec, shot.durationSec, PERFORMANCE_LIMITS.maxSec) : 0;
  const mirror = (next: PerformanceClip | null) => {
    try { onListChange(setShotPerformance(list, shot.id, next)); } catch (e) { toast.error((e as Error).message); }
  };
  const open = async () => {
    setBusy(true);
    try { setVideos((await api.assets()).filter((a) => a.kind === "video" && a.consent)); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const use = async (v: UserAssetView) => {
    // the trim picker when the length is known and longer than the model takes; else the server's default (first 10 s)
    const cut = v.durationSec && v.durationSec > PERFORMANCE_LIMITS.maxSec ? await ask({ name: v.description || "Your video", durationSec: v.durationSec, maxSec: PERFORMANCE_LIMITS.maxSec }) : undefined;
    if (cut === null) return;
    setBusy(true);
    try {
      const r = await api.setShotPerformance(sessionId, shot.id, { assetId: v.id, ...(cut ? cut : {}), part: "body" });
      if (r.performance) mirror({ assetId: r.performance.assetId, assetKey: r.performance.assetKey, inSec: r.performance.inSec, outSec: r.performance.outSec, part: r.performance.part });
      setVideos(null);
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const remove = async () => {
    setBusy(true);
    try { await api.removeShotPerformance(sessionId, shot.id); mirror(null); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-text-muted" role="group" aria-label="Your performance in this shot">
      {picker}
      {clip ? (
        <>
          <span className="inline-flex items-center gap-1 text-text"><Clapperboard size={13} aria-hidden /> Your performance, {sec.toFixed(1)} s</span>
          <span className="text-text-faint">{opts?.available ? `+~$${performanceUsd(sec).toFixed(2)} Motion Control` : `not used here (${opts?.reason ?? "off"})`}</span>
          <button disabled={busy} onClick={() => void remove()} className="rounded-chip p-1 hover:bg-surface-2 disabled:opacity-50" aria-label="Remove your performance from this shot"><X size={13} aria-hidden /></button>
        </>
      ) : videos === null ? (
        <button disabled={busy} onClick={() => void open()} className="inline-flex items-center gap-1 rounded-chip border border-border px-2 py-1.5 hover:text-text disabled:opacity-50"
          title={`One of your own videos drives this person's movement (${PERFORMANCE_LIMITS.minSec}-${PERFORMANCE_LIMITS.maxSec} s, ~$${opts!.usdPerSec.toFixed(3)}/s)`}>
          <Clapperboard size={13} aria-hidden /> {busy ? "Loading..." : "Use my performance"}
        </button>
      ) : videos.length === 0 ? (
        <>
          <span>No consented video of yours yet: upload one in the composer and confirm it is you.</span>
          <button onClick={() => setVideos(null)} className="rounded-chip p-1 hover:bg-surface-2" aria-label="Close"><X size={13} aria-hidden /></button>
        </>
      ) : (
        <>
          <label className="flex items-center gap-1">Your video
            <select aria-label="Pick your video" className={input} defaultValue="" disabled={busy}
              onChange={(e) => { const v = videos.find((x) => x.id === e.target.value); if (v) void use(v); }}>
              <option value="" disabled>choose...</option>
              {videos.map((v) => <option key={v.id} value={v.id}>{(v.description || "Video").slice(0, 40)}{v.durationSec ? ` (${Math.round(v.durationSec)} s)` : ""}</option>)}
            </select>
          </label>
          <span className="text-text-faint">~${(opts!.usdPerSec * Math.min(shot.durationSec, PERFORMANCE_LIMITS.maxSec)).toFixed(2)} extra</span>
          <button onClick={() => setVideos(null)} className="rounded-chip p-1 hover:bg-surface-2" aria-label="Cancel"><X size={13} aria-hidden /></button>
        </>
      )}
    </div>
  );
}
