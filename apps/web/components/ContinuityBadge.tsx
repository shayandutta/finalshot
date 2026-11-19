import { Loader2, ShieldAlert, ShieldCheck, ShieldX, Hourglass } from "lucide-react";
import type { ApiNode } from "@/lib/types";

const LOOK = {
  green: { Icon: ShieldCheck, cls: "text-ok border-ok/50", label: "consistent" },
  amber: { Icon: ShieldAlert, cls: "text-warn border-warn/50", label: "minor drift" },
  red: { Icon: ShieldX, cls: "text-bad border-bad/50", label: "drifted" },
} as const;

/** Continuity as icon + label + face score; the reason is on hover (SPEC_ADDENDUM B4.3). */
export function ContinuityBadge({ node, size = "sm" }: { node: Pick<ApiNode, "continuity" | "continuityJob">; size?: "sm" | "md" }) {
  const pad = size === "md" ? "px-2.5 py-1 text-xs" : "px-2 py-0.5 text-[11px]";
  const base = `inline-flex items-center gap-1 rounded-full border bg-surface-1/90 font-medium backdrop-blur ${pad}`;

  if (node.continuityJob === "waiting_quota") {
    return <span className={`${base} border-warn/50 text-warn`} title="Free daily limit reached, resumes after reset"><Hourglass size={12} aria-hidden /> check waiting</span>;
  }
  if (node.continuityJob) {
    return <span className={`${base} border-border text-text-muted`}><Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden /> checking</span>;
  }
  if (!node.continuity) return null;

  const look = LOOK[node.continuity.score];
  const face = node.continuity.sameFace;
  return (
    <span className={`${base} ${look.cls}`} title={node.continuity.reason}>
      <look.Icon size={12} aria-hidden />
      {look.label}
      {face !== undefined && <span className="font-mono opacity-80">{face.toFixed(1)}</span>}
      <span className="sr-only">: {node.continuity.reason}</span>
    </span>
  );
}
