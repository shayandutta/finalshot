"use client";
import { useRef, useState } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import { MAX_ACTOR_PHOTOS } from "@frameloop/shared";
import { PHOTO_TYPES } from "@/lib/uploadTypes";
import { api, type LibraryItemView, type LibraryKindView } from "@/lib/api";

export const KINDS: { kind: LibraryKindView; title: string; one: string; hint: string }[] = [
  { kind: "actor", title: "Actors", one: "actor", hint: "Real people from your photos. Use them as @name in any film." },
  { kind: "product", title: "Products", one: "product", hint: "Your products, with the exact label text. Every frame is checked against it." },
  { kind: "location", title: "Places", one: "place", hint: "Places from your photos. The film is set in them." },
  { kind: "style", title: "Looks", one: "look", hint: "Colours, light and mood to copy." },
  { kind: "logo", title: "Logos", one: "logo", hint: "Your logo (a PNG with a transparent background works best). Mention it in an ad and it goes on the finished film." },
];

export const toHandle = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);

type Photo = { id: string; url: string; hasFace: boolean };

/**
 * Add a Library item (the Library page, and the composer's "Add yourself" in place, so typed text and settings stay).
 * An actor takes several photos in one pick: the first is the main photo, the rest are extra references (untagged:
 * front, neutral). One consent tick covers the actor and all its photos.
 */
export function AddDialog({ kind, onClose, onSaved }: { kind: LibraryKindView; onClose: () => void; onSaved: (item: LibraryItemView) => void }) {
  const meta = KINDS.find((k) => k.kind === kind)!;
  const many = kind === "actor";
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [uploading, setUploading] = useState(false);
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [handleEdited, setHandleEdited] = useState(false);
  const [description, setDescription] = useState("");
  const [labelText, setLabelText] = useState("");
  const [consent, setConsent] = useState(false);
  const [saving, setSaving] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const photo = photos[0];
  const needsConsent = kind === "actor" || photos.some((p) => p.hasFace);
  const h = handleEdited ? handle : toHandle(name);
  const canSave = !!photo && !uploading && name.trim().length > 0 && /^[a-z0-9][a-z0-9_-]{1,31}$/.test(h) && (!needsConsent || consent) && !saving;

  const upload = async (list: FileList | null) => {
    const files = Array.from(list ?? []);
    if (!files.length) return;
    if (files.some((f) => !PHOTO_TYPES.includes(f.type))) { toast.error("Use a photo (PNG, JPG, WebP, GIF, HEIC...)"); return; }
    const room = many ? 1 + MAX_ACTOR_PHOTOS - photos.length : 1;
    if (files.length > room) toast.error(`At most ${1 + MAX_ACTOR_PHOTOS} photos per actor: the first ${room} are used`);
    setUploading(true);
    try {
      for (const f of files.slice(0, Math.max(0, room))) {
        const a = await api.uploadReference(f);
        const p = { id: a.id, url: a.url, hasFace: a.hasFace };
        setPhotos((now) => (many ? [...now, p] : [p]));
      }
    } catch (e) { toast.error((e as Error).message); }
    finally { setUploading(false); if (file.current) file.current.value = ""; }
  };
  const save = async () => {
    if (!canSave || !photo) return;
    setSaving(true);
    try {
      let item = await api.addLibraryItem({ kind, handle: h, name: name.trim(), assetId: photo.id, ...(description.trim() ? { description: description.trim() } : {}), ...(kind === "product" && labelText.trim() ? { labelText: labelText.trim() } : {}), ...(needsConsent ? { consent } : {}) });
      let failed = 0;
      for (const p of photos.slice(1)) {
        try { item = await api.addActorPhoto(item.id, { assetId: p.id, ...(needsConsent ? { consent } : {}) }); } catch { failed++; }
      }
      if (failed) toast.error(`${failed} extra photo(s) were not added; add them on the Library page`);
      toast.success(`Saved. Type @${h} in Quick Start to use it.`);
      onSaved(item);
    } catch (e) { toast.error((e as Error).message); }
    finally { setSaving(false); }
  };

  return (
    <div role="dialog" aria-modal="true" aria-label={`Add ${meta.one}`} className="fixed inset-0 z-50 grid place-items-center bg-black/60 px-4" onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-[460px] overflow-y-auto rounded-2xl border border-line bg-ink p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-[20px] text-bone">Add {meta.one}</h3>
          <button aria-label="Close" onClick={onClose} className="rounded-full p-1 text-smoke hover:text-bone"><X size={18} /></button>
        </div>
        <button onClick={() => file.current?.click()} disabled={uploading} className="mt-4 grid aspect-[4/3] w-full place-items-center overflow-hidden rounded-xl border border-dashed border-line bg-ink-2 text-[14px] text-smoke hover:border-line-strong">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {photo ? <img src={photo.url} alt="" className="h-full w-full object-cover" /> : uploading ? "Uploading…" : many ? "Upload photos of the actor (pick several: 5 to 10 keep the face the same)" : `Upload a photo of the ${meta.one}`}
        </button>
        <input ref={file} type="file" multiple={many} accept={PHOTO_TYPES.join(",")} className="sr-only" tabIndex={-1} onChange={(e) => void upload(e.target.files)} />
        {many && photos.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {photos.map((p, i) => (
              <span key={p.id} className="relative">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={p.url} alt={i === 0 ? "Main photo" : `Photo ${i + 1}`} className={`h-10 w-10 rounded-md object-cover ${i === 0 ? "ring-2 ring-saffron" : ""}`} />
                <button aria-label="Remove photo" onClick={() => setPhotos((now) => now.filter((x) => x.id !== p.id))} className="absolute -right-1 -top-1 rounded-full bg-kohl p-0.5 text-bone"><X size={10} aria-hidden /></button>
              </span>
            ))}
            <button disabled={uploading || photos.length >= 1 + MAX_ACTOR_PHOTOS} onClick={() => file.current?.click()} className="h-10 rounded-md border border-dashed border-line px-2 text-[12px] text-smoke hover:text-bone disabled:opacity-50">{uploading ? "Uploading…" : "+ More"}</button>
            <span className="w-full text-[12px] text-smoke">{photos.length} photo{photos.length === 1 ? "" : "s"} · the first is the main one</span>
          </div>
        )}
        <label className="mt-4 block text-[13px] text-smoke">Name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === "actor" ? "Maya" : kind === "product" ? "Northfield can" : kind === "location" ? "Lake house" : kind === "logo" ? "Northfield logo" : "Dawn film"} className="mt-1 w-full rounded-lg border border-line bg-ink-2 px-3 py-2 text-[15px] text-bone focus:border-saffron/60 focus:outline-none" />
        </label>
        <label className="mt-3 block text-[13px] text-smoke">Handle
          <div className="mt-1 flex items-center rounded-lg border border-line bg-ink-2 px-3 focus-within:border-saffron/60">
            <span className="text-saffron">@</span>
            <input value={h} onChange={(e) => { setHandleEdited(true); setHandle(e.target.value.toLowerCase()); }} className="w-full bg-transparent px-1 py-2 text-[15px] text-bone focus:outline-none" />
          </div>
        </label>
        {kind === "product" && (
          <label className="mt-3 block text-[13px] text-smoke">Exact label text <span className="text-smoke/70">(what is printed on it)</span>
            <input value={labelText} onChange={(e) => setLabelText(e.target.value)} placeholder="NORTHFIELD COLD BREW OAT LATTE" className="mt-1 w-full rounded-lg border border-line bg-ink-2 px-3 py-2 text-[15px] text-bone focus:border-saffron/60 focus:outline-none" />
          </label>
        )}
        <label className="mt-3 block text-[13px] text-smoke">Notes <span className="text-smoke/70">(optional)</span>
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} className="mt-1 w-full resize-none rounded-lg border border-line bg-ink-2 px-3 py-2 text-[15px] text-bone focus:border-saffron/60 focus:outline-none" />
        </label>
        {needsConsent && (
          <label className="mt-4 flex items-start gap-2.5 text-[14px] text-bone">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1 accent-[var(--color-saffron,#e8a33d)]" />
            <span>{many && photos.length > 1 ? "These are photos of me, or I have this person’s permission to use their likeness." : "This is me, or I have this person’s permission to use their likeness."}</span>
          </label>
        )}
        <button onClick={() => void save()} disabled={!canSave} className="mt-5 w-full rounded-full bg-bone py-2.5 text-[15px] text-kohl disabled:opacity-40">
          {saving ? "Saving…" : `Save as @${h || "handle"}`}
        </button>
      </div>
    </div>
  );
}
