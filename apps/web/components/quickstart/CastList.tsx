"use client";
import type { ShotList } from "@frameloop/shared";
import { MapPin, UserRound } from "lucide-react";

type Entity = ShotList["characters"][number];
const input = "w-full rounded-chip border border-border bg-surface-2 px-2.5 py-1.5 text-sm text-text focus:border-accent focus:outline-none";

/** Characters and locations, editable. Descriptions are reused in every shot. */
export function CastList({ title, kind, items, onChange }: { title: string; kind: "character" | "location"; items: Entity[]; onChange: (items: Entity[]) => void }) {
  const Icon = kind === "character" ? UserRound : MapPin;
  const update = (i: number, patch: Partial<Entity>) => onChange(items.map((it, j) => (j === i ? { ...it, ...patch } : it)));
  return (
    <section>
      <h3 className="mb-2 text-xs font-medium uppercase tracking-widest text-text-faint">{title}</h3>
      <div className="grid gap-2 sm:grid-cols-2">
        {items.map((it, i) => (
          <div key={it.id} className="space-y-1.5 rounded-card border border-border bg-surface-1 p-3">
            <div className="flex items-center gap-2">
              <Icon size={14} className="shrink-0 text-text-muted" aria-hidden />
              <input aria-label={`${kind} name`} className={input} value={it.name} onChange={(e) => update(i, { name: e.target.value })} />
              <span className="font-mono text-[11px] text-text-faint">{it.id}</span>
            </div>
            <textarea aria-label={`${kind} description`} rows={3} className={input} value={it.description} onChange={(e) => update(i, { description: e.target.value })} />
          </div>
        ))}
      </div>
    </section>
  );
}
