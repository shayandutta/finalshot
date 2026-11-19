"use client";
import { appearanceText, CAMERAS, type ShotList } from "@frameloop/shared";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";

type Shot = ShotList["shots"][number];
const input = "rounded-chip border border-border bg-surface-2 px-2.5 py-1.5 text-sm text-text focus:border-accent focus:outline-none";
const chip = "rounded-full border px-2.5 py-0.5 text-xs transition-colors";

interface Props {
  shot: Shot;
  index: number;
  count: number;
  list: ShotList;
  onChange: (patch: Partial<Shot>) => void;
  onMove: (dir: -1 | 1) => void;
  onRemove: () => void;
}

/** One storyboard card: shot label, camera, cast chips, location, duration, action. */
export function ShotCard({ shot, index, count, list, onChange, onMove, onRemove }: Props) {
  const toggleChar = (id: string) =>
    onChange({ characterIds: shot.characterIds.includes(id) ? shot.characterIds.filter((c) => c !== id) : [...shot.characterIds, id] });

  return (
    <article className="glass-1 prism rounded-card p-4">
      <header className="mb-3 flex items-center justify-between">
        <span className="font-mono text-xs tracking-wider text-accent">SH {String(shot.order).padStart(2, "0")}</span>
        <div className="flex items-center gap-1 text-text-muted">
          <button disabled={index === 0} onClick={() => onMove(-1)} className="rounded-chip p-1 hover:bg-surface-2 disabled:opacity-30" aria-label="Move shot up"><ArrowUp size={14} /></button>
          <button disabled={index === count - 1} onClick={() => onMove(1)} className="rounded-chip p-1 hover:bg-surface-2 disabled:opacity-30" aria-label="Move shot down"><ArrowDown size={14} /></button>
          <button disabled={count <= 3} onClick={onRemove} className="rounded-chip p-1 text-bad hover:bg-bad/10 disabled:opacity-30" aria-label="Remove shot"><Trash2 size={14} /></button>
        </div>
      </header>

      <textarea aria-label="Action" rows={2} className={`${input} w-full`} value={shot.action} onChange={(e) => onChange({ action: e.target.value })} />

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <select aria-label="Camera" className={input} value={shot.camera} onChange={(e) => onChange({ camera: e.target.value as Shot["camera"] })}>
          {CAMERAS.map((c) => <option key={c} value={c}>{c.replace("_", " ")}</option>)}
        </select>
        <select aria-label="Location" className={input} value={shot.locationId ?? ""} onChange={(e) => onChange({ locationId: e.target.value || null })}>
          <option value="">no location</option>
          {list.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
        <label className="flex items-center gap-1 text-xs text-text-muted">
          <input type="number" min={3} max={8} aria-label="Duration in seconds" className={`${input} w-16`} value={shot.durationSec} onChange={(e) => onChange({ durationSec: Number(e.target.value) })} />
          sec
        </label>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Characters in this shot">
        {list.characters.map((c) => {
          const on = shot.characterIds.includes(c.id);
          return (
            <button key={c.id} aria-pressed={on} onClick={() => toggleChar(c.id)} title={c.appearance ? appearanceText(c.appearance) : c.description} className={`${chip} ${on ? "border-accent bg-accent/15 text-text" : "border-border text-text-faint hover:text-text-muted"}`}>
              {c.name}
            </button>
          );
        })}
      </div>
    </article>
  );
}
