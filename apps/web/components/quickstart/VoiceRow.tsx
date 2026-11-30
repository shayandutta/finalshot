"use client";
import { lipSyncEstimateUsd, MIN_TALKING_SHOT_SEC, setShotSpeech, type ShotList, type ShotSpeech } from "@frameloop/shared";
import { Mic, X } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { VOICE_TYPES } from "@/lib/uploadTypes";
import { useTrimPicker } from "./chat/TrimPicker";

type Shot = ShotList["shots"][number];
const input = "rounded-chip border border-border bg-surface-2 px-2 py-1 text-xs text-text focus:border-accent focus:outline-none";

/**
 * Lip-sync stream: "Add your voice" on a shot. The user's own recording (audio, or a video with their voice) is put on
 * the shot as spec.speech (setShotSpeech: the shot grows to fit the line + 0.3 s); the clip is lip-synced to it after it
 * is made. In / out default to the whole recording. Shows the lip-sync cost. Minimal; the owner reviews the UI later.
 */
export function VoiceRow({ shot, list, onListChange }: { shot: Shot; list: ShotList; onListChange: (next: ShotList) => void }) {
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [length, setLength] = useState<number | null>(null);
  // Leftovers L3: the composer's upload path: browser precheck, the in / out picker for a too-long file, server conversion
  const trimPicker = useTrimPicker();
  const speech = (shot.spec as { speech?: ShotSpeech } | undefined)?.speech;
  const set = (next: ShotSpeech | null) => {
    try { onListChange(setShotSpeech(list, shot.id, next)); } catch (e) { toast.error((e as Error).message); }
  };
  const upload = async (f: File | undefined) => {
    if (!f) return;
    if (!VOICE_TYPES.includes(f.type)) { toast.error("Choose a voice recording (MP3, WAV, M4A, OGG...) or a video with your voice"); return; }
    setBusy(true);
    try {
      const a = await api.uploadReference(f, trimPicker.ask);
      const sec = a.durationSec ?? 0;
      if (sec < MIN_TALKING_SHOT_SEC) throw new Error(`the recording is too short (at least ${MIN_TALKING_SHOT_SEC} s)`);
      setLength(sec);
      set({ assetId: a.id, inSec: 0, outSec: Math.min(sec, 14) });
    } catch (e) { if (!(e instanceof ApiError && e.status === 0)) toast.error((e as Error).message); } finally {
      setBusy(false); if (file.current) file.current.value = "";
    }
  };
  const line = speech ? speech.outSec - speech.inSec : 0;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-text-muted" role="group" aria-label="Your voice in this shot">
      <input ref={file} type="file" hidden accept={VOICE_TYPES.join(",")} onChange={(e) => void upload(e.target.files?.[0])} />
      {trimPicker.picker}
      {!speech ? (
        <button disabled={busy} onClick={() => file.current?.click()} className="inline-flex items-center gap-1 rounded-chip border border-border px-2 py-1.5 hover:text-text disabled:opacity-50">
          <Mic size={13} aria-hidden /> {busy ? "Uploading..." : "Add your voice"}
        </button>
      ) : (
        <>
          <span className="inline-flex items-center gap-1 text-text"><Mic size={13} aria-hidden /> Your voice, {line.toFixed(1)} s</span>
          <label className="flex items-center gap-1">from
            <input type="number" step={0.1} min={0} aria-label="Voice starts at (s)" className={`${input} w-16`} value={speech.inSec}
              onChange={(e) => { const v = Math.max(0, Number(e.target.value)); if (v < speech.outSec) set({ ...speech, inSec: v }); }} />
          </label>
          <label className="flex items-center gap-1">to
            <input type="number" step={0.1} min={0} max={length ?? undefined} aria-label="Voice ends at (s)" className={`${input} w-16`} value={speech.outSec}
              onChange={(e) => { const v = Number(e.target.value); if (v > speech.inSec && (length === null || v <= length)) set({ ...speech, outSec: v }); }} />
          </label>
          <span className="text-text-faint">lip sync ~${lipSyncEstimateUsd(Math.max(shot.durationSec, 2)).toFixed(2)}</span>
          <button onClick={() => set(null)} className="rounded-chip p-1 hover:bg-surface-2" aria-label="Remove your voice from this shot"><X size={13} aria-hidden /></button>
        </>
      )}
    </div>
  );
}
