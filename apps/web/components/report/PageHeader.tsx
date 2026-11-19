import { ArrowLeft } from "lucide-react";
import Link from "next/link";

export function PageHeader({ projectId, title, kicker }: { projectId: string; title: string; kicker: string }) {
  return (
    <header className="flex h-14 items-center gap-3 border-b border-border bg-surface-1 px-4">
      <Link href={`/projects/${projectId}`} className="rounded-chip p-1.5 text-text-muted hover:bg-surface-2" aria-label="Back to canvas"><ArrowLeft size={16} /></Link>
      <span className="font-mono text-xs uppercase tracking-[0.2em] text-accent">{kicker}</span>
      <h1 className="font-serif text-2xl">{title}</h1>
    </header>
  );
}
