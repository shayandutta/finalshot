"use client";
import type { MediaAssetView } from "@frameloop/shared";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AdminShell, input } from "@/components/admin/AdminShell";
import { adminApi, type Film } from "@/lib/adminApi";

const empty = { title: "", slug: "", logline: "", videoAssetId: "", posterAssetId: "", featured: false, status: "draft" as const };

/** Showcase films: create / edit, featured, publish, reorder. Published films replace the landing showcase tiles. */
export default function Showcase() {
  const [films, setFilms] = useState<Film[]>([]);
  const [media, setMedia] = useState<MediaAssetView[]>([]);
  const [form, setForm] = useState<typeof empty>(empty);
  const load = useCallback(() => adminApi.films().then(setFilms).catch((e) => toast.error((e as Error).message)), []);
  useEffect(() => { void load(); adminApi.media().then((m) => setMedia(m.filter((x) => x.status === "ready"))).catch(() => undefined); }, [load]);

  const videos = media.filter((m) => m.kind === "video");
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    try { await adminApi.createFilm(form); setForm(empty); toast.success("Film added"); void load(); } catch (err) { toast.error((err as Error).message); }
  };
  const move = async (i: number, by: number) => {
    const ids = films.map((f) => f.id);
    [ids[i], ids[i + by]] = [ids[i + by]!, ids[i]!];
    await adminApi.reorderFilms(ids);
    void load();
  };
  const patch = (id: string, b: Partial<Film>) => adminApi.updateFilm(id, b).then(load).catch((e) => toast.error((e as Error).message));
  const pick = (label: string, value: string, onChange: (v: string) => void, list: MediaAssetView[]) => (
    <select aria-label={label} className={input} value={value} onChange={(e) => onChange(e.target.value)} required>
      <option value="">{label}…</option>
      {list.map((m) => <option key={m.id} value={m.id}>{m.altText || m.id} ({m.kind})</option>)}
    </select>
  );

  return (
    <AdminShell title="Showcase">
      <form onSubmit={create} className="grid gap-3 rounded-[var(--radius)] border border-[var(--border)] p-5 md:grid-cols-3">
        <input required placeholder="Title" aria-label="Title" className={input} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value, slug: form.slug || e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") })} />
        <input required placeholder="slug" aria-label="Slug" className={input} value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} />
        <input placeholder="Logline" aria-label="Logline" className={input} value={form.logline} onChange={(e) => setForm({ ...form, logline: e.target.value })} />
        {pick("Video", form.videoAssetId, (v) => setForm({ ...form, videoAssetId: v }), videos)}
        {pick("Poster", form.posterAssetId, (v) => setForm({ ...form, posterAssetId: v }), media)}
        <button className="pill pill-solid justify-center">Add film</button>
      </form>

      <ol className="mt-8 divide-y divide-[var(--border)] border-y border-[var(--border)]">
        {films.map((f, i) => (
          <li key={f.id} className="flex flex-wrap items-center gap-3 py-4">
            <div className="flex flex-col">
              <button aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)} className="p-0.5 text-text-muted disabled:opacity-30"><ArrowUp size={14} /></button>
              <button aria-label="Move down" disabled={i === films.length - 1} onClick={() => move(i, 1)} className="p-0.5 text-text-muted disabled:opacity-30"><ArrowDown size={14} /></button>
            </div>
            <div className="min-w-0 flex-1"><p className="display text-xl">{f.title}</p><p className="font-mono text-xs text-text-muted">/{f.slug} · {f.logline}</p></div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.featured} onChange={(e) => void patch(f.id, { featured: e.target.checked })} /> featured</label>
            <button onClick={() => void patch(f.id, { status: f.status === "published" ? "draft" : "published" })} className={`pill h-9 text-sm ${f.status === "published" ? "pill-solid" : "pill-glass"}`}>{f.status}</button>
            <button onClick={() => adminApi.deleteFilm(f.id).then(load)} className="pill pill-glass h-9 text-sm text-bad">Delete</button>
          </li>
        ))}
        {films.length === 0 && <li className="py-6 text-sm text-text-muted">No films yet. Until there are published films, the landing showcase shows its section tiles.</li>}
      </ol>
    </AdminShell>
  );
}
