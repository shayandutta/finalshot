"use client";
import { Film, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import type { ProjectSummary } from "@/lib/types";

/** Studio home: project list + new project. Posters and Quickstart arrive later. */
export default function Home() {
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
    <main className="mx-auto max-w-5xl px-8 py-14">
      <p className="font-mono text-xs uppercase tracking-[0.2em] text-accent">frameloop · studio</p>
      <h1 className="mt-3 text-5xl font-semibold tracking-tight">Your <em className="font-serif font-normal">films</em></h1>

      <form onSubmit={create} className="mt-10 flex gap-2">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Name a new film…"
          aria-label="New film title"
          className="flex-1 glass-2 rounded-card px-4 py-3 text-text placeholder:text-text-faint focus:border-accent focus:outline-none"
        />
        <button className="inline-flex items-center gap-2 rounded-card bg-accent px-5 font-medium text-accent-fg hover:brightness-110">
          <Plus size={16} /> New film
        </button>
      </form>

      {projects === null && <div className="mt-10 grid grid-cols-3 gap-4">{[0, 1, 2].map((i) => <div key={i} className="h-36 animate-pulse rounded-card bg-surface-1" />)}</div>}

      {projects?.length === 0 && (
        <p className="mt-16 text-center font-serif text-3xl text-text-muted">Your first film starts with a sentence.</p>
      )}

      {projects && projects.length > 0 && (
        <ul className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {projects.map((p) => (
            <li key={p.id}>
              <Link href={`/projects/${p.id}`} className="group block glass-1 prism rounded-card p-5 transition-transform hover:-translate-y-1">
                <div className="flex aspect-[832/480] items-center justify-center rounded-chip bg-surface-2 text-text-faint">
                  <Film size={28} strokeWidth={1.25} aria-hidden />
                </div>
                <h2 className="mt-4 truncate font-serif text-2xl group-hover:text-accent">{p.title}</h2>
                <p className="mt-1 font-mono text-xs text-text-faint">{new Date(p.createdAt).toLocaleString()}</p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
