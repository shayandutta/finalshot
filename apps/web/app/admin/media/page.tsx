"use client";
import type { MediaAssetView } from "@frameloop/shared";
import { X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AdminShell, input } from "@/components/admin/AdminShell";
import { adminApi, putWithProgress } from "@/lib/adminApi";
import { playVideo } from "@/lib/playVideo";

type Detail = MediaAssetView & { usages: string[] };

/** Media library: drag-and-drop upload with progress, search, filter, detail drawer (alt, credit, usages, delete). */
export default function AdminMedia() {
  const [items, setItems] = useState<MediaAssetView[]>([]);
  const [uploads, setUploads] = useState<Record<string, number>>({});
  const [kind, setKind] = useState("");
  const [q, setQ] = useState("");
  const [over, setOver] = useState(false);
  const [open, setOpen] = useState<Detail | null>(null);

  const load = useCallback(() => adminApi.media(kind, q).then(setItems).catch((e) => toast.error((e as Error).message)), [kind, q]);
  useEffect(() => { const t = setTimeout(() => void load(), 200); return () => clearTimeout(t); }, [load]);
  useEffect(() => {
    if (!items.some((i) => i.status === "processing")) return;
    const t = setTimeout(() => void load(), 3000);
    return () => clearTimeout(t);
  }, [items, load]);

  const upload = async (files: FileList | File[] | null) => {
    for (const file of Array.from(files ?? [])) {
      try {
        const { id, uploadUrl, contentType } = await adminApi.createUpload(file);
        await putWithProgress(uploadUrl, file, contentType, (p) => setUploads((u) => ({ ...u, [file.name]: p })));
        await adminApi.completeUpload(id);
        toast.success(`${file.name} uploaded, processing…`);
      } catch (err) {
        toast.error(`${file.name}: ${(err as Error).message}`);
      } finally {
        setUploads(({ [file.name]: _, ...rest }) => rest);
      }
    }
    void load();
  };

  const save = async (patch: { altText?: string; credit?: string | null }) => {
    if (!open) return;
    try { await adminApi.updateMedia(open.id, patch); toast.success("Saved"); void load(); } catch (e) { toast.error((e as Error).message); }
  };

  return (
    <AdminShell title="Media" actions={
      <label className="pill pill-solid cursor-pointer">Upload <span aria-hidden>↗</span>
        <input type="file" multiple accept="image/jpeg,image/png,image/webp,image/avif,video/mp4,video/quicktime,video/webm" className="sr-only" onChange={(e) => void upload(e.target.files)} />
      </label>
    }>
      <div onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); void upload(e.dataTransfer.files); }}
        className={`mb-8 grid place-items-center rounded-[var(--radius)] border border-dashed p-8 text-sm text-text-muted transition-colors ${over ? "border-[var(--text)] bg-white/[0.04]" : "border-[var(--border-strong)]"}`}>
        Drop images (≤15 MB: jpg, png, webp, avif) or videos (≤300 MB: mp4, mov, webm) here
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search alt text or credit…" aria-label="Search media" className={`${input} max-w-xs`} />
        {["", "image", "video"].map((k) => <button key={k} onClick={() => setKind(k)} aria-pressed={kind === k} className={`pill h-9 text-sm ${kind === k ? "pill-solid" : "pill-glass"}`}>{k || "all"}</button>)}
      </div>
      {Object.entries(uploads).map(([name, p]) => (
        <div key={name} className="mt-4 max-w-md"><p className="text-sm text-text-muted">{name}</p><div className="mt-1 h-1 rounded-full bg-white/10"><div className="h-1 rounded-full bg-[var(--text)]" style={{ width: `${Math.round(p * 100)}%` }} /></div></div>
      ))}

      <ul className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {items.map((m) => (
          <li key={m.id}>
            <button onClick={() => adminApi.mediaDetail(m.id).then(setOpen)} className="block w-full overflow-hidden rounded-[var(--radius)] border border-[var(--border)] text-left hover:border-[var(--border-strong)]">
              <div className="slot-ph relative aspect-video">
                {m.posterUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={m.posterUrl} alt={m.altText || ""} className="absolute inset-0 h-full w-full object-cover" />
                )}
                {m.previewUrl && <video src={m.previewUrl} muted loop playsInline className="absolute inset-0 h-full w-full object-cover opacity-0 transition-opacity hover:opacity-100" onMouseEnter={(e) => playVideo(e.currentTarget)} onMouseLeave={(e) => e.currentTarget.pause()} />}
                <span className={`label absolute left-2 top-2 rounded-full bg-kohl/60 px-2 py-1 text-[10px] ${m.status === "failed" ? "text-bad" : ""}`}>{m.kind} · {m.status}</span>
              </div>
              <p className={`truncate p-3 text-sm ${m.altText ? "" : "text-warn"}`}>{m.altText || "needs alt text"}</p>
            </button>
          </li>
        ))}
      </ul>

      {open && (
        <aside role="dialog" aria-modal="true" aria-label="Media details" className="fixed inset-y-0 right-0 z-[80] w-full max-w-md overflow-y-auto border-l border-[var(--border)] bg-ink p-6" onKeyDown={(e) => e.key === "Escape" && setOpen(null)}>
          <div className="flex items-center justify-between"><p className="display text-2xl">Details</p><button onClick={() => setOpen(null)} className="pill pill-glass h-8" aria-label="Close"><X size={14} /></button></div>
          <div className="slot-ph relative mt-5 aspect-video overflow-hidden rounded-lg">
            {open.kind === "video" && open.url ? <video src={open.url} poster={open.posterUrl ?? undefined} controls className="absolute inset-0 h-full w-full object-contain" />
              : open.url && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={open.url} alt={open.altText} className="absolute inset-0 h-full w-full object-contain" />
              )}
          </div>
          <p className="mt-3 font-mono text-xs text-text-muted">{open.width}×{open.height}{open.durationSec ? ` · ${open.durationSec}s` : ""} · {(open.sizeBytes / 1e6).toFixed(1)} MB · {open.mimeType}</p>
          {open.error && <p className="mt-2 text-sm text-bad">{open.error}</p>}
          <label className="mt-6 block"><span className="label text-[10px] text-text-muted">Alt text (required to publish)</span>
            <textarea rows={2} defaultValue={open.altText} onBlur={(e) => e.target.value !== open.altText && void save({ altText: e.target.value })} className={`${input} mt-1`} /></label>
          <label className="mt-4 block"><span className="label text-[10px] text-text-muted">Credit</span>
            <input defaultValue={open.credit ?? ""} onBlur={(e) => void save({ credit: e.target.value || null })} className={`${input} mt-1`} /></label>
          <p className="label mt-6 text-[10px] text-text-muted">Used by</p>
          <p className="mt-1 text-sm">{open.usages.length ? open.usages.join(", ") : "nothing"}</p>
          <button disabled={open.usages.length > 0} onClick={() => adminApi.deleteMedia(open.id).then(() => { toast.success("Deleted"); setOpen(null); void load(); }).catch((e) => toast.error((e as Error).message))}
            className="pill pill-glass mt-6 text-bad disabled:opacity-40" title={open.usages.length ? "Remove it from those places first" : undefined}>Delete</button>
        </aside>
      )}
    </AdminShell>
  );
}
