"use client";
import { MediaSlotSchema, type MediaSlotData } from "@frameloop/shared";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import type { z } from "zod";
import { input } from "./AdminShell";
import { MediaPicker } from "./MediaPicker";

type Any = z.ZodType;
type Def = { type: string; innerType?: Any; element?: Any; shape?: Record<string, Any>; entries?: Record<string, string>; values?: unknown[] };
const def = (s: Any) => (s as unknown as { def: Def }).def;
/** Unwrap optional / nullable / default to the real field type. */
function base(s: Any): Any {
  let cur = s;
  while (["optional", "nullable", "default"].includes(def(cur).type) && def(cur).innerType) cur = def(cur).innerType!;
  return cur;
}
const shapeOf = (s: Any) => (s as unknown as { shape: Record<string, Any> }).shape;
const label = (k: string) => k.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());
// fields the editor shouldn't touch (internal ids / resolved URLs)
const HIDDEN = new Set(["src", "poster", "assetId", "id"]);

/** A blank value for a schema, used when adding an array item. */
function blank(s: Any, path: string): unknown {
  const b = base(s);
  if (b === MediaSlotSchema) return { slot: path, kind: "image", ratio: "16/9", alt: "Describe this image" } satisfies MediaSlotData;
  const d = def(b);
  if (d.type === "object") return Object.fromEntries(Object.entries(shapeOf(b)).map(([k, v]) => [k, blank(v, `${path}.${k}`)]));
  if (d.type === "array") return [];
  if (d.type === "enum") return Object.values(d.entries ?? {})[0];
  if (d.type === "number") return 0;
  if (d.type === "boolean") return false;
  return "";
}

/**
 * A form generated from a section's Zod schema: strings, enums, numbers,
 * booleans, nested objects, lists (add / remove / reorder) and media slots
 * (picker). The server validates again on save and on render.
 */
export function SchemaForm({ schema, value, onChange, path = "" }: { schema: Any; value: unknown; onChange: (v: unknown) => void; path?: string }) {
  const s = base(schema);
  const d = def(s);

  if (s === MediaSlotSchema) return <MediaPicker slot={value as MediaSlotData} onChange={onChange} />;

  if (d.type === "object") {
    const obj = (value ?? {}) as Record<string, unknown>;
    return (
      <div className="space-y-4">
        {Object.entries(shapeOf(s)).filter(([k]) => !HIDDEN.has(k)).map(([k, child]) => (
          <div key={k}>
            <p className="label mb-1.5 text-[10px] text-text-muted">{label(k)}</p>
            <SchemaForm schema={child} value={obj[k]} path={`${path}.${k}`} onChange={(v) => onChange({ ...obj, [k]: v })} />
          </div>
        ))}
      </div>
    );
  }

  if (d.type === "array") {
    const list = (Array.isArray(value) ? value : []) as unknown[];
    const set = (next: unknown[]) => onChange(next);
    const move = (i: number, by: number) => { const n = [...list]; [n[i], n[i + by]] = [n[i + by], n[i]]; set(n); };
    return (
      <div className="space-y-2">
        {list.map((item, i) => (
          <div key={i} className="flex gap-2 rounded-lg border border-[var(--border)] p-2">
            <div className="min-w-0 flex-1"><SchemaForm schema={d.element!} value={item} path={`${path}.${i}`} onChange={(v) => set(list.map((x, j) => (j === i ? v : x)))} /></div>
            <div className="flex flex-col gap-1">
              <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)} className="rounded p-1 text-text-muted hover:text-[var(--text)] disabled:opacity-30"><ArrowUp size={14} /></button>
              <button type="button" aria-label="Move down" disabled={i === list.length - 1} onClick={() => move(i, 1)} className="rounded p-1 text-text-muted hover:text-[var(--text)] disabled:opacity-30"><ArrowDown size={14} /></button>
              <button type="button" aria-label="Remove" onClick={() => set(list.filter((_, j) => j !== i))} className="rounded p-1 text-bad"><Trash2 size={14} /></button>
            </div>
          </div>
        ))}
        <button type="button" onClick={() => set([...list, blank(d.element!, `${path.slice(1)}.${list.length}`)])} className="pill pill-glass h-8 text-xs"><Plus size={13} /> Add</button>
      </div>
    );
  }

  if (d.type === "enum") {
    const options = Object.values(d.entries ?? {});
    return <select className={input} value={String(value)} onChange={(e) => onChange(e.target.value)}>{options.map((o) => <option key={o} value={o}>{o}</option>)}</select>;
  }
  if (d.type === "boolean") return <input type="checkbox" checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)} />;
  if (d.type === "number") return <input type="number" className={input} value={Number(value ?? 0)} onChange={(e) => onChange(Number(e.target.value))} />;

  const text = String(value ?? "");
  return text.length > 60
    ? <textarea rows={3} className={input} value={text} onChange={(e) => onChange(e.target.value)} />
    : <input className={input} value={text} onChange={(e) => onChange(e.target.value)} />;
}
