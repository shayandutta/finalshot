"use client";
import { Activity, ArrowLeft, BarChart3, Clapperboard, Coins, FileText, Play, RefreshCw, Wrench } from "lucide-react";
import Link from "next/link";
import { QuotaChips } from "../QuotaChips";
import { XrayToggle } from "../XrayToggle";
import type { StalePreview } from "@frameloop/shared";

// whitespace-nowrap + shrink-0: labels never wrap onto several lines
const btn = "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-chip px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-40";
const nav = "hidden xl:inline-flex"; // secondary links: icon-only below xl

/** Slate-style header: title, credits, and the project-wide actions. */
export function TopBar(props: {
  projectId: string;
  title: string;
  credits: number | null;
  stale: StalePreview;
  pendingCount: number;
  redCount: number;
  onFixDrifted: () => void;
  canAssemble: boolean;
  onAssemble: () => void;
  onPipeline: () => void;
  onRegenerateStale: () => void;
  onGenerateAll: () => void;
}) {
  const n = props.stale.staleNodeIds.length;
  return (
    <header className="glass-2 relative z-20 flex h-14 shrink-0 items-center justify-between gap-4 border-x-0 border-t-0 px-4">
      <div className="flex min-w-0 items-center gap-3">
        <Link href="/studio" className="rounded-chip p-1.5 text-text-muted hover:bg-surface-2" aria-label="Back to studio">
          <ArrowLeft size={16} />
        </Link>
        <h1 className="display truncate text-2xl leading-none" title={props.title}>{props.title}</h1>
      </div>
      <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto [scrollbar-width:none]">
        <Link href={`/projects/${props.projectId}/quickstart`} className={`${btn} text-text-muted hover:bg-surface-2`}>
          <FileText size={14} /> <span className={nav}>Script</span>
        </Link>
        <button onClick={props.onPipeline} className={`${btn} text-text-muted hover:bg-surface-2`}><Activity size={14} /> <span className={nav}>Pipeline</span></button>
        <Link href={`/projects/${props.projectId}/film`} className={`${btn} text-text-muted hover:bg-surface-2`}>
          <Clapperboard size={14} /> <span className={nav}>Film</span>
        </Link>
        <Link href={`/projects/${props.projectId}/report`} className={`${btn} text-text-muted hover:bg-surface-2`}>
          <BarChart3 size={14} /> <span className={nav}>Report</span>
        </Link>
        <span className="hidden 2xl:contents"><QuotaChips /></span>
        <XrayToggle className="!h-8 shrink-0 !px-3 text-sm" />
        <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-border px-3 py-1 font-mono text-xs text-text-muted" title="Available credits">
          <Coins size={13} aria-hidden /> {props.credits ?? "—"}
        </span>
        <button disabled={props.redCount === 0} onClick={props.onFixDrifted} className={`${btn} border border-bad/50 text-bad hover:bg-bad/10`}>
          <Wrench size={14} /> Fix drifted ({props.redCount})
        </button>
        <button disabled={n === 0} onClick={props.onRegenerateStale} className={`${btn} border border-warn/50 text-warn hover:bg-warn/10`} title={`~${props.stale.estimatedCredits} credits`}>
          <RefreshCw size={14} /> Regenerate stale ({n})
        </button>
        <button disabled={!props.canAssemble} onClick={props.onAssemble} className={`${btn} border border-border-strong text-text hover:bg-surface-2`}>
          <Clapperboard size={14} /> Assemble
        </button>
        <button disabled={props.pendingCount === 0} onClick={props.onGenerateAll} className={`${btn} bg-accent text-accent-fg hover:brightness-110`}>
          <Play size={14} /> Generate ({props.pendingCount})
        </button>
      </div>
    </header>
  );
}
