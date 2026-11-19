"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { GlassRing } from "@/components/landing/GlassRing";
import { MediaSlot } from "@/components/landing/MediaSlot";
import { XrayToggle } from "@/components/XrayToggle";
import { api } from "@/lib/api";
import type { ProjectSummary } from "@/lib/types";

/** Status chip text from real counts only. */
function status(s: ProjectSummary["summary"]): { text: string; tone: string } | null {
  if (!s) return null;
  if (s.generating) return { text: "generating…", tone: "text-info border-info/40" };
  if (s.shots === 0) return { text: "no shots yet", tone: "text-text-muted border-[var(--border)]" };
  if (s.drifted > 0) return { text: `${s.drifted} drifted`, tone: "text-bad border-bad/40" };
  if (s.checked === s.shots) return { text: `${s.shots} shots · all checked`, tone: "text-ok border-ok/40" };
  return { text: `${s.shots} shots`, tone: "text-text-muted border-[var(--border)]" };
}

/** Studio home (VISUAL_PASS §5). */
export default function Studio() {
  const router = useRouter();
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [title, setTitle] = useState("");

  useEffect(() => {
    api.listProjects().then(setProjects).catch((err) => toast.error((err as Error).message));
  }, []);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    try {
      const p = await api.createProject(title.trim());
      router.push(`/projects/${p.id}/quickstart`);
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  return (
    <div className="min-h-screen">
      <nav className="wrap flex h-20 items-center justify-between" aria-label="Studio">
        <Link href="/" className="flex items-center gap-2.5 text-[17px] font-medium tracking-tight"><GlassRing size={26} /> frameloop</Link>
        <XrayToggle />
      </nav>
      <main className="wrap pb-32 pt-[clamp(48px,10vh,120px)]">
        <p className="label text-text-muted">frameloop · studio</p>
        <h1 className="display t-section mt-4">Your <span className="accent-word">films</span></h1>

        <form onSubmit={create} className="mt-14 flex items-center gap-2 rounded-full border border-[var(--border)] bg-white/[0.04] p-2 pl-6 focus-within:border-[var(--border-strong)]">
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Name a new film…" aria-label="New film title"
            className="min-w-0 flex-1 bg-transparent text-lg text-[var(--text)] placeholder:text-text-muted focus:outline-none" />
          <button className="pill pill-solid shrink-0">New film <span aria-hidden>↗</span></button>
        </form>

        {projects === null && (
          <div className="mt-16 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">{[0, 1, 2].map((i) => <div key={i} className="slot-ph relative aspect-video rounded-[var(--radius)]" />)}</div>
        )}
        {projects?.length === 0 && <p className="display mt-24 text-center text-[clamp(32px,4vw,64px)] text-text-muted">Your first film starts with a <span className="accent-word">sentence.</span></p>}

        {projects && projects.length > 0 && (
          <ul className="mt-16 grid gap-x-6 gap-y-12 sm:grid-cols-2 lg:grid-cols-3">
            {projects.map((p) => {
              const chip = status(p.summary);
              return (
                <li key={p.id}>
                  <Link href={`/projects/${p.id}`} className="group block transition-transform duration-300 hover:-translate-y-0.5">
                    <div className="relative overflow-hidden rounded-[var(--radius)]">
                      <MediaSlot media={{ slot: `studio.${p.id}`, kind: "image", ratio: "16/9", alt: `${p.title} poster`, src: p.summary?.posterUrl ?? undefined }} showLabel={false} />
                      <div className="pointer-events-none absolute inset-0 bg-gradient-to-tr from-transparent via-white/0 to-white/0 transition-colors group-hover:via-white/[0.04] group-hover:to-white/[0.10]" />
                    </div>
                    <div className="mt-4 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h2 className="display truncate text-[24px]">{p.title}</h2>
                        <p className="mt-1 font-mono text-xs text-text-muted">{new Date(p.createdAt).toLocaleDateString()}</p>
                      </div>
                      {chip && <span className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] ${chip.tone}`}>{chip.text}</span>}
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </main>
    </div>
  );
}
