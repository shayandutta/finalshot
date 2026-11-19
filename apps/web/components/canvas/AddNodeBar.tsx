"use client";
import type { NodeType } from "@frameloop/shared";
import { Plus } from "lucide-react";
import { NODE_META } from "@/lib/nodeMeta";

const ORDER: NodeType[] = ["character_sheet", "location_ref", "shot_keyframe", "shot_video", "final_film"];

/** Floating toolbar to add nodes by hand. */
export function AddNodeBar({ onAdd }: { onAdd: (type: NodeType) => void }) {
  return (
    <div className="absolute left-4 top-4 z-10 flex gap-1 rounded-card border border-border bg-surface-1/95 p-1 backdrop-blur">
      {ORDER.map((type) => {
        const meta = NODE_META[type];
        return (
          <button
            key={type}
            onClick={() => onAdd(type)}
            className="inline-flex items-center gap-1.5 rounded-chip px-2.5 py-1.5 text-xs font-medium text-text-muted hover:bg-surface-2 hover:text-text"
          >
            <Plus size={12} aria-hidden />
            <meta.icon size={13} aria-hidden />
            {meta.label}
          </button>
        );
      })}
    </div>
  );
}
