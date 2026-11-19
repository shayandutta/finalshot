"use client";
import type { MediaAssetView, MediaSlotData } from "@frameloop/shared";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { adminApi } from "@/lib/adminApi";

/** Pick a ready asset of the slot's kind. The slot keeps its id/ratio; it gains assetId (+ alt from the asset). */
export function MediaPicker({ slot, onChange }: { slot: MediaSlotData; onChange: (s: MediaSlotData) => void }) {
  const [open, setOpen] = useState(false);
  const [assets, setAssets] = useState<MediaAssetView[]>([]);
  const [chosen, setChosen] = useState<MediaAssetView | null>(null);

  useEffect(() => {
    if (slot.assetId) adminApi.mediaDetail(slot.assetId).then(setChosen).catch(() => setChosen(null));
    else setChosen(null);
  }, [slot.assetId]);
  useEffect(() => {
    if (open) adminApi.media(slot.kind).then((a) => setAssets(a.filter((x) => x.status === "ready"))).catch(() => setAssets([]));
  }, [open, slot.kind]);

  return (
    <div className="flex items-center gap-3 rounded-lg border border-[var(--border)] p-2">
      <div className="slot-ph relative aspect-video w-28 shrink-0 overflow-hidden rounded-md">
        {chosen?.posterUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={chosen.posterUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
        )}
      </div>
      <div className="min-w-0 flex-1 text-xs">
        <p className="label text-[10px] text-text-muted">{slot.slot} · {slot.kind} · {slot.ratio}</p>
        <p className="mt-1 truncate">{chosen ? chosen.altText || <span className="text-warn">no alt text yet (needed to publish)</span> : <span className="text-text-muted">placeholder</span>}</p>
      </div>
      <button type="button" onClick={() => setOpen(true)} className="pill pill-glass h-8 text-xs">Choose</button>
      {slot.assetId && <button type="button" onClick={() => onChange({ ...slot, assetId: undefined })} className="pill pill-glass h-8 text-xs">Clear</button>}

      {open && (
        <div role="dialog" aria-modal="true" aria-label={`Choose ${slot.kind}`} className="fixed inset-0 z-[80] grid place-items-center bg-black/70 p-6" onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
          <div className="max-h-[80vh] w-full max-w-4xl overflow-y-auto rounded-[var(--radius)] border border-[var(--border)] bg-[#111] p-5">
            <div className="mb-4 flex items-center justify-between">
              <p className="display text-2xl">Choose a {slot.kind}</p>
              <button onClick={() => setOpen(false)} className="pill pill-glass h-8" aria-label="Close"><X size={14} /></button>
            </div>
            {assets.length === 0 && <p className="text-sm text-text-muted">No ready {slot.kind}s yet. Upload some in Media.</p>}
            <ul className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {assets.map((a) => (
                <li key={a.id}>
                  <button type="button" onClick={() => { onChange({ ...slot, assetId: a.id, alt: a.altText || slot.alt }); setOpen(false); }} className="block w-full overflow-hidden rounded-lg border border-[var(--border)] text-left hover:border-[var(--border-strong)]">
                    <div className="slot-ph relative aspect-video">
                      {a.posterUrl && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={a.posterUrl} alt={a.altText} className="absolute inset-0 h-full w-full object-cover" />
                      )}
                    </div>
                    <p className="truncate p-2 text-xs text-text-muted">{a.altText || "(no alt text)"}</p>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
