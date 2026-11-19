import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { FLAGS } from "@/lib/flags";

export function PageHeader({ projectId, title, kicker }: { projectId: string; title: string; kicker: string }) {
  return (
    <header className="flex h-14 items-center gap-3 glass-2 border-x-0 border-t-0 px-4">
      <Link href={FLAGS.canvas ? `/projects/${projectId}` : `/projects/${projectId}/quickstart`} className="rounded-chip p-1.5 text-text-muted hover:bg-surface-2" aria-label="Back to canvas"><ArrowLeft size={16} /></Link>
      <span className="font-mono text-xs uppercase tracking-[0.2em] text-accent">{kicker}</span>
      <h1 className="display text-2xl">{title}</h1>
    </header>
  );
}
