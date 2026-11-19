"use client";
import { estimateCredits } from "@frameloop/shared";
import { Dices, Play, Save, Trash2, X } from "lucide-react";
import { useState } from "react";
import { NODE_META } from "@/lib/nodeMeta";
import type { ApiNode } from "@/lib/types";
import { StatusChip } from "../StatusChip";
import { ContinuityPanel } from "./ContinuityPanel";
import { ParamFields } from "./ParamFields";

interface Props {
  node: ApiNode;
  message?: string;
  onClose: () => void;
  onSave: (params: Record<string, unknown>, seed: number) => Promise<void>;
  onGenerate: () => Promise<void>;
  onDelete: () => Promise<void>;
  onRecheck: () => Promise<void>;
}

const btn = "inline-flex items-center justify-center gap-1.5 rounded-chip px-3 py-2 text-sm font-medium transition-colors disabled:opacity-40";

/** Right-hand drawer: preview + editable params + actions for the selected node. */
export function Inspector({ node, message, onClose, onSave, onGenerate, onDelete, onRecheck }: Props) {
  const meta = NODE_META[node.type];
  const [params, setParams] = useState(node.params);
  const [seed, setSeed] = useState(node.seed);
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(params) !== JSON.stringify(node.params) || seed !== node.seed;
  const run = (fn: () => Promise<void>) => async () => {
    setBusy(true);
    try { await fn(); } finally { setBusy(false); }
  };

  return (
    <aside className="flex h-full w-[360px] shrink-0 flex-col border-l border-border bg-surface-1">
      <header className="flex items-center justify-between border-b border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <meta.icon size={16} className="text-text-muted" aria-hidden />
          <h2 className="text-sm font-semibold">{meta.label}</h2>
          <span className="font-mono text-xs text-text-faint">v{node.version}</span>
        </div>
        <button onClick={onClose} className="rounded-chip p-1 text-text-muted hover:bg-surface-2" aria-label="Close inspector">
          <X size={16} />
        </button>
      </header>

      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        <div className="aspect-[832/480] overflow-hidden rounded-chip border border-border bg-surface-2">
          {node.outputUrl &&
            (meta.media === "video" ? (
              <video src={node.outputUrl} controls muted loop className="h-full w-full object-cover" />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={node.outputUrl} alt="" className="h-full w-full object-cover" />
            ))}
        </div>
        <div className="flex items-center justify-between">
          <StatusChip status={node.status} />
          <span className="font-mono text-xs text-text-faint">~{estimateCredits(node.type, params)} credits</span>
        </div>
        {(node.status === "failed" || node.status === "waiting_quota") && message && <p className="rounded-chip border border-bad/40 bg-bad/10 p-2 text-xs text-bad">{message}</p>}

        {node.type === "shot_video" && <ContinuityPanel node={node} onRecheck={onRecheck} />}

        <ParamFields type={node.type} params={params} onChange={(k, v) => setParams((p) => ({ ...p, [k]: v }))} />

        <label className="block">
          <span className="mb-1 block text-xs font-medium text-text-muted">Seed</span>
          <div className="flex gap-2">
            <input readOnly value={seed} className="w-full rounded-chip border border-border bg-surface-2 px-3 py-2 font-mono text-sm text-text-muted" />
            <button onClick={() => setSeed(Math.floor(Math.random() * 2 ** 31))} className={`${btn} border border-border text-text-muted hover:bg-surface-2`} aria-label="New random seed">
              <Dices size={15} />
            </button>
          </div>
        </label>
      </div>

      <footer className="space-y-2 border-t border-border p-4">
        <button disabled={!dirty || busy} onClick={run(() => onSave(params, seed))} className={`${btn} w-full border border-border-strong text-text hover:bg-surface-2`}>
          <Save size={15} /> Save changes
        </button>
        <div className="flex gap-2">
          <button disabled={busy || dirty} onClick={run(onGenerate)} className={`${btn} flex-1 bg-accent text-accent-fg hover:brightness-110`}>
            <Play size={15} /> Generate
          </button>
          <button disabled={busy} onClick={run(onDelete)} className={`${btn} border border-border text-bad hover:bg-bad/10`} aria-label="Delete node">
            <Trash2 size={15} />
          </button>
        </div>
        {dirty && <p className="text-center text-xs text-text-faint">Save before generating.</p>}
      </footer>
    </aside>
  );
}
