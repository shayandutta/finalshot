"use client";
import { CAMERAS, type NodeType } from "@frameloop/shared";

type Params = Record<string, unknown>;
const field = "w-full rounded-chip border border-border bg-surface-2 px-3 py-2 text-sm text-text placeholder:text-text-faint focus:border-accent focus:outline-none";
const label = "mb-1 block text-xs font-medium text-text-muted";

function Text({ name, title, value, onChange, rows = 3 }: { name: string; title: string; value: unknown; onChange: (k: string, v: unknown) => void; rows?: number }) {
  return (
    <label className="block">
      <span className={label}>{title}</span>
      <textarea rows={rows} className={field} value={String(value ?? "")} onChange={(e) => onChange(name, e.target.value)} />
    </label>
  );
}

/** The editable params for each node type (they match the shared Zod schemas). */
export function ParamFields({ type, params, onChange }: { type: NodeType; params: Params; onChange: (k: string, v: unknown) => void }) {
  switch (type) {
    case "character_sheet":
      return (
        <>
          <Text name="description" title="Description" value={params.description} onChange={onChange} rows={4} />
          <Text name="style" title="Style" value={params.style} onChange={onChange} rows={2} />
        </>
      );
    case "location_ref":
      return <Text name="description" title="Description" value={params.description} onChange={onChange} rows={4} />;
    case "shot_keyframe":
      return (
        <>
          <Text name="action" title="Action" value={params.action} onChange={onChange} rows={4} />
          <label className="block">
            <span className={label}>Camera</span>
            <select className={field} value={String(params.camera)} onChange={(e) => onChange("camera", e.target.value)}>
              {CAMERAS.map((c) => (
                <option key={c} value={c}>{c.replace("_", " ")}</option>
              ))}
            </select>
          </label>
        </>
      );
    case "shot_video":
      return (
        <>
          <Text name="motionPrompt" title="Motion" value={params.motionPrompt} onChange={onChange} />
          <label className="block">
            <span className={label}>Duration (seconds, 1–10)</span>
            <input
              type="number" min={1} max={10} className={field}
              value={Number(params.durationSec ?? 3)}
              onChange={(e) => onChange("durationSec", Number(e.target.value))}
            />
          </label>
        </>
      );
    case "final_film":
      return <p className="text-sm text-text-muted">Joins every connected shot video, in shot order, into one film (832×480, 24fps). Generate waits until all shots are done.</p>;
  }
}
