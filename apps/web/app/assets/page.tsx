"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/shell/AppShell";
import { BrandKitPanel } from "@/components/library/BrandKitPanel";
import { PHOTO_TYPES } from "@/lib/uploadTypes";
import { api, type FaceModelInfo, type LibraryItemView, type LibraryKindView } from "@/lib/api";
import { mediaDuration } from "@/lib/mediaDuration";
import { useTrimPicker } from "@/components/quickstart/chat/TrimPicker";

const KINDS: { kind: LibraryKindView; title: string; one: string; hint: string }[] = [
  { kind: "actor", title: "Actors", one: "actor", hint: "Real people from your photos. Use them as @name in any film." },
  { kind: "product", title: "Products", one: "product", hint: "Your products, with the exact label text. Every frame is checked against it." },
  { kind: "location", title: "Places", one: "place", hint: "Places from your photos. The film is set in them." },
  { kind: "style", title: "Looks", one: "look", hint: "Colours, light and mood to copy." },
  { kind: "logo", title: "Logos", one: "logo", hint: "Your logo (a PNG with a transparent background works best). Mention it in an ad and it goes on the finished film." },
];

const toHandle = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);

/**
 * E1 Library: saved actors, products, places and looks. Type @handle in the composer to use one; it binds to the
 * film by role and name. Real people need consent ("this is me, or I have their permission").
 */
export default function Library() {
  const [items, setItems] = useState<LibraryItemView[]>([]);
  const [uploads, setUploads] = useState<Awaited<ReturnType<typeof api.assets>>>([]);
  const [adding, setAdding] = useState<LibraryKindView | null>(null);
  const load = () => { api.library().then(setItems).catch(() => undefined); api.assets().then(setUploads).catch(() => undefined); };
  useEffect(load, []);
  const byKind = useMemo(() => new Map(KINDS.map((k) => [k.kind, items.filter((i) => i.kind === k.kind)])), [items]);

  return (
    <AppShell>
      <div className="h-full overflow-y-auto"><div className="mx-auto max-w-[1100px] px-4 pb-24 pt-10 sm:pt-24">
        <h1 className="font-serif text-[clamp(40px,5vw,56px)] font-normal leading-[1.05] tracking-[-0.01em] text-bone">Library</h1>
        <p className="mt-2 text-smoke">Save your actors, products, places and looks once. Type <span className="text-bone">@name</span> in Quick Start to use them in any film.</p>

        <BrandKitPanel logos={byKind.get("logo") ?? []} />

        {KINDS.map((k) => (
          <section key={k.kind} className="mt-12">
            <div className="flex items-end justify-between gap-4">
              <div>
                <h2 className="text-[22px] text-bone">{k.title}</h2>
                <p className="mt-1 text-[13px] text-smoke">{k.hint}</p>
              </div>
              <button onClick={() => setAdding(k.kind)} className="flex shrink-0 items-center gap-1.5 rounded-full border border-line bg-ink-2 px-3.5 py-2 text-[14px] text-bone hover:bg-ink-3">
                <Plus size={15} aria-hidden /> Add {k.one}
              </button>
            </div>
            {(byKind.get(k.kind) ?? []).length === 0
              ? <p className="mt-4 text-[14px] text-smoke">None yet.</p>
              : <ul className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-4">{(byKind.get(k.kind) ?? []).map((i) => <ItemCard key={i.id} item={i} onChanged={load} />)}</ul>}
          </section>
        ))}

        {uploads.length > 0 && (
          <section className="mt-16">
            <h2 className="text-[22px] text-bone">Uploaded references</h2>
            <p className="mt-1 text-[13px] text-smoke">Images you attached in Quick Start.</p>
            <ul className="mt-4 grid grid-cols-3 gap-3 md:grid-cols-6">{uploads.map((a) => (
              <li key={a.id} className="overflow-hidden rounded-xl border border-line">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={a.url} alt={a.description || "reference"} className="aspect-square w-full object-cover" />
              </li>
            ))}</ul>
          </section>
        )}
      </div></div>
      {adding && <AddDialog kind={adding} onClose={() => setAdding(null)} onSaved={() => { setAdding(null); load(); }} />}
    </AppShell>
  );
}

const ANGLE_LABEL: Record<string, string> = { front: "Front", three_quarter_left: "3/4 left", three_quarter_right: "3/4 right", profile_left: "Left profile", profile_right: "Right profile" };
const EXPRESSION_LABEL: Record<string, string> = { neutral: "Neutral", smiling: "Smiling", talking: "Talking" };

/**
 * WORKFLOWS_PLAN Phase 6c (§4g-1): an actor's extra reference photos, each tagged by angle and expression. 5-10 photos
 * (front, both three-quarters, a profile, smiling, talking) keep the face the same in every frame.
 */
function ActorPhotos({ item, onChanged }: { item: LibraryItemView; onChanged: () => void }) {
  const [angle, setAngle] = useState("three_quarter_left");
  const [expression, setExpression] = useState("neutral");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const photos = item.photos ?? [];
  const add = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    try {
      const a = await api.uploadReference(f);
      await api.addActorPhoto(item.id, { assetId: a.id, angle, expression, ...(consent ? { consent: true } : {}) });
      onChanged();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); if (file.current) file.current.value = ""; }
  };
  return (
    <div className="mt-2 border-t border-line pt-2">
      <p className="text-[12px] text-smoke">{photos.length + 1} photo{photos.length ? "s" : ""} · 5 to 10 keep the face the same · 10 to 20 for a face model</p>
      {photos.length > 0 && (
        <ul className="mt-1.5 flex flex-wrap gap-1.5">{photos.map((p) => (
          <li key={p.assetId} className="relative" title={`${ANGLE_LABEL[p.angle] ?? p.angle}, ${EXPRESSION_LABEL[p.expression] ?? p.expression}`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {p.url ? <img src={p.url} alt={ANGLE_LABEL[p.angle] ?? p.angle} className="h-10 w-10 rounded-md object-cover" /> : <span className="block h-10 w-10 rounded-md bg-ink-2" />}
            <button aria-label="Remove photo" onClick={() => void api.removeActorPhoto(item.id, p.assetId).then(onChanged, () => undefined)} className="absolute -right-1 -top-1 rounded-full bg-kohl p-0.5 text-bone"><Trash2 size={10} aria-hidden /></button>
          </li>
        ))}</ul>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <select aria-label="Angle" value={angle} onChange={(e) => setAngle(e.target.value)} className="h-7 rounded-md border border-line bg-ink-2 px-1.5 text-[12px] text-bone">
          {Object.entries(ANGLE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <select aria-label="Expression" value={expression} onChange={(e) => setExpression(e.target.value)} className="h-7 rounded-md border border-line bg-ink-2 px-1.5 text-[12px] text-bone">
          {Object.entries(EXPRESSION_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <button disabled={busy || (!item.consent && !consent)} onClick={() => file.current?.click()} className="h-7 rounded-md bg-bone px-2.5 text-[12px] font-medium text-kohl disabled:opacity-50">{busy ? "Adding…" : "Add a photo"}</button>
        <input ref={file} type="file" accept={PHOTO_TYPES.join(",")} className="sr-only" tabIndex={-1} onChange={(e) => void add(e.target.files?.[0])} />
      </div>
      {!item.consent && (
        <label className="mt-1.5 flex items-start gap-1.5 text-[12px] text-smoke">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5" /> This is me, or I have this person's permission
        </label>
      )}
    </div>
  );
}

/**
 * Gap #14 (Leftovers L2): how the actor is used on Kling shots (its consented photos, and its video when added, go to
 * Kling as an identity element), how many are ready, and the actor's one short video (3-8 s, only this person). A longer
 * video asks for the part to keep (the composer's trim picker); the server cuts it.
 */
function KlingElementPanel({ item, onChanged }: { item: LibraryItemView; onChanged: () => void }) {
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const { picker, ask } = useTrimPicker();
  const k = item.klingElement;
  const add = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    try {
      const sec = await mediaDuration(f);
      if (sec !== undefined && sec < 3) throw new Error(`the video is ${sec.toFixed(1)} s: an actor video is 3 to 8 s`);
      const part = sec !== undefined && sec > 8.05 ? await ask({ name: f.name, durationSec: sec, maxSec: 8 }) : undefined;
      if (part === null) return;
      const a = await api.uploadReference(f, undefined, part);
      await api.addActorVideo(item.id, { assetId: a.id, consent: true, singlePerson: true });
      onChanged();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); if (file.current) file.current.value = ""; }
  };
  if (!k) return null;
  return (
    <div className="mt-2 border-t border-line pt-2">
      {picker}
      <p className="text-[12px] text-bone">Kling identity element</p>
      <p className="mt-0.5 text-[12px] text-smoke">
        {k.ready ? "Used on Kling shots: " : `Not used yet (needs ${k.minPhotos} consented photos or a video): `}
        {k.photos} of 4 consented photos ready{k.video ? " + your video" : ""}.
      </p>
      {item.video ? (
        <p className="mt-1 flex items-center gap-1.5 text-[12px] text-smoke">
          Video, {item.video.durationSec.toFixed(1)} s{item.video.consent ? "" : " (consent needed)"}
          <button aria-label="Remove video" onClick={() => void api.removeActorVideo(item.id).then(onChanged, (e: Error) => toast.error(e.message))} className="rounded-full p-0.5 hover:bg-ink-2"><Trash2 size={11} aria-hidden /></button>
        </p>
      ) : (
        <>
          <label className="mt-1.5 flex items-start gap-1.5 text-[12px] text-smoke">
            <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} className="mt-0.5" /> Only this person is in the video, and it is me or I have their permission
          </label>
          <button disabled={busy || !ok} onClick={() => file.current?.click()} className="mt-1.5 h-7 rounded-md bg-bone px-2.5 text-[12px] font-medium text-kohl disabled:opacity-50">{busy ? "Adding…" : "Add a 3-8 s video"}</button>
          <input ref={file} type="file" accept="video/mp4,video/quicktime" className="sr-only" tabIndex={-1} onChange={(e) => void add(e.target.files?.[0])} />
        </>
      )}
    </div>
  );
}

/**
 * Trained face model (2026-11-26): 10-20 photos of the actor -> a model of their face that repaints it in every keyframe
 * (checked against their photos). Paid (the price is shown and confirmed) and needs consent; refreshes while training.
 */
function FacePanel({ item }: { item: LibraryItemView }) {
  const [info, setInfo] = useState<FaceModelInfo | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const photoCount = (item.photos?.length ?? 0) + 1;
  const load = () => api.faceModel(item.id).then(setInfo, () => setInfo(null));
  useEffect(() => { void load(); }, [item.id, photoCount]); // eslint-disable-line react-hooks/exhaustive-deps
  const training = info?.model?.status === "training";
  useEffect(() => {
    if (!training) return;
    const t = setInterval(() => void load(), 20_000);
    return () => clearInterval(t);
  }, [training]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!info || !info.available) return null;
  const m = info.model;
  const enough = photoCount >= info.minPhotos;
  const train = async () => {
    if (!window.confirm(`Train a face model for ${item.name}? It costs $${info.priceUsd.toFixed(2)} and takes about 5 minutes.`)) return;
    setBusy(true);
    try { await api.trainFaceModel(item.id, { consent: true, confirmUsd: info.priceUsd }); await load(); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="mt-2 border-t border-line pt-2">
      <p className="text-[12px] text-bone">Face model{m ? ` · ${m.status === "ready" ? "ready" : m.status === "training" ? "training (about 5 min)" : "failed"}` : ""}</p>
      {m?.status === "failed" && m.error && <p className="mt-0.5 text-[12px] text-smoke">{m.error}</p>}
      {m?.status === "ready" && <p className="mt-0.5 text-[12px] text-smoke">Used in every film with @{item.handle}: the face is checked against your photos.</p>}
      {(!m || m.status !== "training") && (
        <>
          <p className="mt-0.5 text-[12px] text-smoke">{enough ? `${Math.min(photoCount, info.maxPhotos)} photos ready.` : `${photoCount} of ${info.minPhotos} photos.`} {info.guide}</p>
          <label className="mt-1.5 flex items-start gap-1.5 text-[12px] text-smoke">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5" /> These are photos of me, or I have this person's consent
          </label>
          <button disabled={busy || !enough || !consent} onClick={() => void train()} className="mt-1.5 h-7 rounded-md bg-bone px-2.5 text-[12px] font-medium text-kohl disabled:opacity-50">
            {busy ? "Starting…" : `${m?.status === "ready" ? "Retrain" : "Train"} face model · $${info.priceUsd.toFixed(2)}, ~5 min`}
          </button>
        </>
      )}
    </div>
  );
}

function ItemCard({ item, onChanged }: { item: LibraryItemView; onChanged: () => void }) {
  const remove = async () => {
    if (!window.confirm(`Remove @${item.handle} from your library? Films already made keep it.`)) return;
    await api.removeLibraryItem(item.id).catch(() => undefined);
    onChanged();
  };
  return (
    <li className="group relative overflow-hidden rounded-xl border border-line bg-ink">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {item.imageUrl ? <img src={item.imageUrl} alt={item.name} className="aspect-square w-full object-cover" /> : <div className="aspect-square w-full bg-ink-2" />}
      <div className="p-3">
        <p className="truncate text-[15px] text-bone">{item.name}</p>
        <p className="truncate text-[13px] text-saffron">@{item.handle}</p>
        {item.labelText && <p className="mt-1 truncate text-[12px] text-smoke" title={item.labelText}>Label: “{item.labelText}”</p>}
        {item.kind === "actor" && <p className="mt-1 text-[12px] text-smoke">{item.consent ? "Consent confirmed" : "Consent needed"}</p>}
        {item.kind === "actor" && <ActorPhotos item={item} onChanged={onChanged} />}
        {item.kind === "actor" && <KlingElementPanel item={item} onChanged={onChanged} />}
        {item.kind === "actor" && <FacePanel item={item} />}
      </div>
      <button aria-label={`Remove ${item.name}`} onClick={() => void remove()} className="absolute right-2 top-2 rounded-full bg-kohl/80 p-1.5 text-bone opacity-0 transition-opacity hover:bg-kohl group-hover:opacity-100 focus:opacity-100">
        <Trash2 size={14} aria-hidden />
      </button>
    </li>
  );
}

function AddDialog({ kind, onClose, onSaved }: { kind: LibraryKindView; onClose: () => void; onSaved: () => void }) {
  const meta = KINDS.find((k) => k.kind === kind)!;
  const [photo, setPhoto] = useState<{ id: string; url: string; hasFace: boolean } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [handleEdited, setHandleEdited] = useState(false);
  const [description, setDescription] = useState("");
  const [labelText, setLabelText] = useState("");
  const [consent, setConsent] = useState(false);
  const [saving, setSaving] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const needsConsent = kind === "actor" || !!photo?.hasFace;
  const h = handleEdited ? handle : toHandle(name);
  const canSave = !!photo && name.trim().length > 0 && /^[a-z0-9][a-z0-9_-]{1,31}$/.test(h) && (!needsConsent || consent) && !saving;

  const upload = async (f: File | undefined) => {
    if (!f) return;
    if (!PHOTO_TYPES.includes(f.type)) { toast.error("Use a photo (PNG, JPG, WebP, GIF, HEIC...)"); return; }
    setUploading(true);
    try { const a = await api.uploadReference(f); setPhoto({ id: a.id, url: a.url, hasFace: a.hasFace }); }
    catch (e) { toast.error((e as Error).message); }
    finally { setUploading(false); }
  };
  const save = async () => {
    if (!canSave || !photo) return;
    setSaving(true);
    try {
      await api.addLibraryItem({ kind, handle: h, name: name.trim(), assetId: photo.id, ...(description.trim() ? { description: description.trim() } : {}), ...(kind === "product" && labelText.trim() ? { labelText: labelText.trim() } : {}), ...(needsConsent ? { consent } : {}) });
      toast.success(`Saved. Type @${h} in Quick Start to use it.`);
      onSaved();
    } catch (e) { toast.error((e as Error).message); }
    finally { setSaving(false); }
  };

  return (
    <div role="dialog" aria-modal="true" aria-label={`Add ${meta.one}`} className="fixed inset-0 z-50 grid place-items-center bg-black/60 px-4" onClick={onClose}>
      <div className="w-full max-w-[460px] rounded-2xl border border-line bg-ink p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-[20px] text-bone">Add {meta.one}</h3>
          <button aria-label="Close" onClick={onClose} className="rounded-full p-1 text-smoke hover:text-bone"><X size={18} /></button>
        </div>
        <button onClick={() => file.current?.click()} disabled={uploading} className="mt-4 grid aspect-[4/3] w-full place-items-center overflow-hidden rounded-xl border border-dashed border-line bg-ink-2 text-[14px] text-smoke hover:border-line-strong">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {photo ? <img src={photo.url} alt="" className="h-full w-full object-cover" /> : uploading ? "Uploading…" : `Upload a photo of the ${meta.one}`}
        </button>
        <input ref={file} type="file" accept={PHOTO_TYPES.join(",")} className="sr-only" tabIndex={-1} onChange={(e) => void upload(e.target.files?.[0])} />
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
            <span>This is me, or I have this person’s permission to use their likeness.</span>
          </label>
        )}
        <button onClick={() => void save()} disabled={!canSave} className="mt-5 w-full rounded-full bg-bone py-2.5 text-[15px] text-kohl disabled:opacity-40">
          {saving ? "Saving…" : `Save as @${h || "handle"}`}
        </button>
      </div>
    </div>
  );
}
