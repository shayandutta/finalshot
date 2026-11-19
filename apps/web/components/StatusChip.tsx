import { AlertTriangle, Check, CircleDashed, Clock, Hourglass, Loader2, X } from "lucide-react";
import type { NodeStatus } from "@/lib/types";

/** Status as icon + text + colour, never colour alone (SPEC_ADDENDUM B1). */
const STYLE: Record<NodeStatus, { label: string; cls: string; Icon: typeof Check; spin?: boolean }> = {
  idle: { label: "idle", cls: "text-text-faint border-border", Icon: CircleDashed },
  stale: { label: "stale", cls: "text-warn border-warn/40", Icon: AlertTriangle },
  queued: { label: "queued", cls: "text-info border-info/40", Icon: Clock },
  running: { label: "running", cls: "text-accent border-accent/40", Icon: Loader2, spin: true },
  waiting_quota: { label: "waiting for quota", cls: "text-warn border-warn/40", Icon: Hourglass },
  succeeded: { label: "done", cls: "text-ok border-ok/40", Icon: Check },
  failed: { label: "failed", cls: "text-bad border-bad/40", Icon: X },
};

export function StatusChip({ status }: { status: NodeStatus }) {
  const s = STYLE[status];
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${s.cls}`}>
      <s.Icon size={12} className={s.spin ? "animate-spin motion-reduce:animate-none" : ""} aria-hidden />
      {s.label}
    </span>
  );
}
