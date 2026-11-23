"use client";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { memo, useRef } from "react";
import { INPUT_RULES } from "@frameloop/shared";
import { NODE_WIDTH } from "@/lib/layout";
import { NODE_META, summary } from "@/lib/nodeMeta";
import type { ApiNode } from "@/lib/types";
import { ContinuityBadge } from "../ContinuityBadge";
import { StatusChip } from "../StatusChip";
import { playVideo } from "@/lib/playVideo";

export type FrameNodeData = { node: ApiNode; dimmed: boolean; needsManual?: boolean; message?: string };
export type FrameNodeType = Node<FrameNodeData, "frame">;

/**
 * A node is a card with its real media (SPEC_ADDENDUM B4.3):
 * fixed 832:480 media box (no layout shift), video plays muted on hover,
 * dashed amber outline when stale, tungsten sweep line while running.
 */
function FrameNodeView({ data, selected }: NodeProps<FrameNodeType>) {
  const { node, dimmed, needsManual, message } = data;
  const meta = NODE_META[node.type];
  const video = useRef<HTMLVideoElement>(null);
  const takesInputs = INPUT_RULES[node.type].length > 0;
  const hasOutputs = node.type !== "final_film";

  const outline =
    node.status === "stale" ? "border-dashed border-warn" : selected ? "border-accent" : "border-border hover:border-border-strong";

  return (
    <div
      style={{ width: NODE_WIDTH }}
      className={`relative overflow-hidden glass-1 prism rounded-card border transition-[opacity,transform] hover:-translate-y-0.5 duration-200 ${outline} ${dimmed ? "opacity-30" : ""}`}
    >
      {takesInputs && <Handle type="target" position={Position.Left} className="!h-3 !w-3" />}

      <div className="relative aspect-[832/480] bg-surface-2">
        {node.outputUrl && meta.media === "image" && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={node.outputUrl} alt={`${meta.label} output`} className="h-full w-full object-cover" />
        )}
        {node.outputUrl && meta.media === "video" && (
          <video
            ref={video}
            src={node.outputUrl}
            muted
            loop
            playsInline
            preload="metadata"
            className="h-full w-full object-cover"
            onMouseEnter={() => playVideo(video.current)}
            onMouseLeave={() => video.current?.pause()}
          />
        )}
        {node.type === "shot_video" && (
          <div className="absolute left-2 top-2 flex flex-col items-start gap-1">
            <ContinuityBadge node={node} />
            {needsManual && (
              <span className="rounded-full border border-bad/50 bg-surface-1/90 px-2 py-0.5 text-[11px] font-medium text-bad" title="Two automatic fixes did not help. Edit the keyframe by hand.">
                needs manual edit
              </span>
            )}
          </div>
        )}
        {!node.outputUrl && (
          <div className="slot-ph relative h-full w-full overflow-hidden">
            <span className="label absolute bottom-2 left-2 text-[9px] text-text-muted">{meta.label} · {meta.media}</span>
          </div>
        )}
      </div>

      <div className="space-y-2 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-xs font-medium text-text-muted">
            <meta.icon size={13} aria-hidden />
            {meta.label}
            <span className="font-mono text-text-faint">v{node.version}</span>
          </span>
          <StatusChip status={node.status} />
        </div>
        <p className="line-clamp-2 text-[13px] leading-snug text-text">{summary(node.type, node.params)}</p>
        {message && (node.status === "running" || node.status === "queued") && <p className="truncate font-mono text-[11px] text-text-muted" title={message}>{message}</p>}
      </div>

      {node.status === "running" && (
        <div className="absolute inset-x-0 bottom-0 h-0.5 overflow-hidden" aria-hidden>
          <div className="sweep h-full w-2/5 bg-accent" />
        </div>
      )}

      {hasOutputs && <Handle type="source" position={Position.Right} className="!h-3 !w-3" />}
    </div>
  );
}

export const FrameNode = memo(FrameNodeView);
