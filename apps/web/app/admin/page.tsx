"use client";
import type { MediaAssetView } from "@frameloop/shared";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { GlassRing } from "@/components/landing/GlassRing";
import { adminApi, putWithProgress } from "@/lib/adminApi";

/** Media library (minimal, Milestone 12): upload with progress, processing status, poster + hover preview, alt text. */
export default function AdminMedia() {
  const router = useRouter();
  const [items, setItems] = useState<MediaAssetView[]>([]);
  const [uploads, setUploads] = useState<Record<string, number>>({});
  const [kind, setKind] = useState("");

  const load = useCallback(() => adminApi.media(kind).then(setItems).catch((e) => toast.error((e as Error).message)), [kind]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!items.some((i) => i.status === "processing")) return;
    const t = setTimeout(() => void load(), 3000); // poll while ffmpeg works
    return () => clearTimeout(t);
  }, [items, load]);

  const upload = async (files: FileList | null) => {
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

  return (
    <div className="wrap min-h-screen pb-24">
      <nav className="flex h-20 items-center justify-between">
        <span className="flex items-center gap-2.5 text-[17px] font-medium tracking-tight"><GlassRing size={24} /> frameloop admin</span>
        <div className="flex gap-2">
          <button className="pill pill-glass" onClick={() => router.push("/admin/password")}>Password</button>
          <button className="pill pill-glass" onClick={() => adminApi.logoutAll().then(() => router.replace("/admin/login"))}>Log out everywhere</button>
          <button className="pill pill-solid" onClick={() => adminApi.logout().then(() => router.replace("/admin/login"))}>Log out</button>
        </div>
      </nav>
      <h1 className="display t-section mt-8">Media</h1>

      <div className="mt-10 flex flex-wrap items-center gap-3">
        <label className="pill pill-solid cursor-pointer">
          Upload <span aria-hidden>↗</span>
          <input type="file" multiple accept="image/jpeg,image/png,image/webp,image/avif,video/mp4,video/quicktime,video/webm" className="sr-only" onChange={(e) => void upload(e.target.files)} />
        </label>
        {["", "image", "video"].map((k) => (
          <button key={k} onClick={() => setKind(k)} aria-pressed={kind === k} className={`pill ${kind === k ? "pill-solid" : "pill-glass"}`}>{k || "all"}</button>
        ))}
      </div>
      {Object.entries(uploads).map(([name, p]) => (
        <div key={name} className="mt-4 max-w-md">
          <p className="text-sm text-text-muted">{name}</p>
          <div className="mt-1 h-1 rounded-full bg-white/10"><div className="h-1 rounded-full bg-[var(--text)]" style={{ width: `${Math.round(p * 100)}%` }} /></div>
        </div>
      ))}

      <ul className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
        {items.map((m) => (
          <li key={m.id} className="overflow-hidden rounded-[var(--radius)] border border-[var(--border)]">
            <div className="slot-ph relative aspect-video">
              {m.posterUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={m.posterUrl} alt={m.altText || "no alt text yet"} className="absolute inset-0 h-full w-full object-cover" />
              )}
              {m.previewUrl && <video src={m.previewUrl} muted loop playsInline className="absolute inset-0 h-full w-full object-cover opacity-0 transition-opacity hover:opacity-100" onMouseEnter={(e) => void e.currentTarget.play()} onMouseLeave={(e) => e.currentTarget.pause()} />}
              <span className="label absolute left-2 top-2 rounded-full bg-black/60 px-2 py-1 text-[10px]">{m.kind} · {m.status}</span>
            </div>
            <div className="space-y-2 p-3">
              <p className="font-mono text-[11px] text-text-muted">{m.width && `${m.width}×${m.height}`}{m.durationSec ? ` · ${m.durationSec}s` : ""} · {(m.sizeBytes / 1e6).toFixed(1)} MB</p>
              {m.error && <p className="text-xs text-bad">{m.error}</p>}
              <input defaultValue={m.altText} placeholder="Alt text (required to publish)" aria-label="Alt text"
                onBlur={(e) => e.target.value !== m.altText && adminApi.updateMedia(m.id, { altText: e.target.value }).then(() => toast.success("Saved")).catch((err) => toast.error((err as Error).message))}
                className="w-full rounded-lg border border-[var(--border)] bg-transparent px-2.5 py-1.5 text-sm focus:outline-none" />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
