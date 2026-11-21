"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AdminShell, input } from "@/components/admin/AdminShell";
import { adminApi, goldenFileUrl, putWithProgress, type GoldenGalleryItem, type GoldenIdeaRun } from "@/lib/adminApi";

/**
 * Golden gate (ROADMAP.md §3): every golden film of a run, its lock ledger and contact sheets,
 * and a 1-5 "would I post this?" rating. Gallery comparisons (uploaded by hand from public
 * galleries) are private to this page.
 */
export default function AdminGolden() {
  const [runs, setRuns] = useState<{ runId: string; ideas: GoldenIdeaRun[] }[]>([]);
  const [runId, setRunId] = useState<string>("");
  const [gallery, setGallery] = useState<GoldenGalleryItem[]>([]);

  const load = useCallback(async () => {
    try {
      const r = await adminApi.goldenRuns();
      setRuns(r);
      setRunId((cur) => cur || r[0]?.runId || "");
      setGallery(await adminApi.goldenGallery());
    } catch (e) { toast.error((e as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const run = useMemo(() => runs.find((r) => r.runId === runId), [runs, runId]);
  const rated = run?.ideas.filter((i) => i.rating?.rating).length ?? 0;
  const avg = run && rated ? (run.ideas.reduce((s, i) => s + (i.rating?.rating ?? 0), 0) / rated).toFixed(1) : "–";

  return (
    <AdminShell title="Golden" actions={
      <select aria-label="Golden run" value={runId} onChange={(e) => setRunId(e.target.value)} className={`${input} w-auto`}>
        {runs.map((r) => <option key={r.runId} value={r.runId}>{r.runId} ({r.ideas.length})</option>)}
      </select>
    }>
      {!runs.length && <p className="text-text-muted">No golden runs yet. Run <code>pnpm golden</code> (keyframes only, $0).</p>}
      {run && <p className="mb-6 text-sm text-text-muted">{run.ideas.length} ideas · rated {rated} · average {avg} / 5 · launch bar: average ≥ 4 and “would post” on ≥ 9 of 12</p>}
      <div className="space-y-10">{run?.ideas.map((i) => <IdeaCard key={i.dir} runId={run.runId} idea={i} onRated={load} />)}</div>
      <Gallery items={gallery} ideas={run?.ideas ?? []} onChange={load} />
    </AdminShell>
  );
}

function IdeaCard({ runId, idea, onRated }: { runId: string; idea: GoldenIdeaRun; onRated: () => void }) {
  const [notes, setNotes] = useState(idea.rating?.notes ?? "");
  const [open, setOpen] = useState(false);
  const f = (p: string) => goldenFileUrl(runId, `${idea.dir}/${p}`);
  const rate = async (n: number) => {
    try { await adminApi.goldenRate(runId, idea.ideaId, n, notes); toast.success(`Rated ${n}`); onRated(); } catch (e) { toast.error((e as Error).message); }
  };
  const flow = async (ok: boolean) => {
    try { await adminApi.goldenFlow(runId, idea.ideaId, ok); toast.success(`Flow: ${ok ? "yes" : "no"}`); onRated(); } catch (e) { toast.error((e as Error).message); }
  };
  const m = idea.metrics;
  const board = idea.storyboard ?? [];
  return (
    <section className="rounded-[var(--radius)] border border-[var(--border)] p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-medium">{idea.title} <span className="text-sm font-normal text-text-muted">{idea.ideaId} · {idea.aspect} · {idea.durationSec}s · {idea.mode}{idea.kind === "gallery" ? " · compare with gallery" : ""}</span></h2>
        {m && <span className="text-sm text-text-muted">{m.locksPassed}/{m.locksTotal} checks · film {m.filmTotal ? `${m.filmPassed}/${m.filmTotal}` : "–"} · dupes {m.duplicateKeyframes} · stills {m.mainSubjectStills} · ${m.costUsd.toFixed(2)} · {m.minutes} min</span>}
      </div>
      <p className="mt-1 text-sm text-text-muted">{idea.text}</p>
      {idea.status !== "done" && <p className="mt-2 text-sm text-[#f66]">{idea.status}: {idea.error}</p>}
      {idea.diff.length > 0 && <p className="mt-2 text-sm text-[#fc6]">{idea.diff.join(" · ")}</p>}
      {idea.hasFilm && <video src={f("film.mp4")} controls preload="none" className="mt-4 max-h-[480px] rounded-[12px] bg-black" />}
      {idea.filmProblems && idea.filmProblems.length > 0 && <p className="mt-2 text-sm text-[#fc6]">Film: {idea.filmProblems.join(" · ")}</p>}
      {board.some((b) => b.beat) ? (
        // A2.5 storyboard: shots in film order, the beat label under each
        <div className="mt-4 flex gap-3 overflow-x-auto pb-2">
          {board.map((b) => (
            <figure key={b.shotId} className="w-[220px] shrink-0">
              {b.file ? <img src={f(b.file)} alt={b.shotId} className="w-full rounded-[8px]" /> : <div className="grid h-[124px] place-items-center rounded-[8px] bg-black/40 text-sm text-[#f66]">not made</div>}
              <figcaption className="mt-1 text-xs text-text-muted"><b className="text-text">{(b.beat ?? "no beat").toUpperCase()}</b> · {b.shotId} · {b.camera} · {b.durationSec}s<br />{b.text}</figcaption>
            </figure>
          ))}
        </div>
      ) : idea.keyframes.length > 0 && <img src={f("keyframes.png")} alt="keyframes" className="mt-4 w-full rounded-[8px]" />}
      {idea.galleryShots && idea.galleryShots.length > 0 && (
        // A2.5 benchmark: the gallery video's own shot list, beside ours
        <div className="mt-3">
          <p className="text-sm text-text-muted">Gallery video · {idea.galleryShots.length} shots</p>
          <div className="mt-1 flex gap-3 overflow-x-auto pb-2">
            {idea.galleryShots.map((g) => (
              <figure key={g.index} className="w-[160px] shrink-0">
                <img src={f(g.file)} alt={`gallery shot ${g.index + 1}`} className="w-full rounded-[8px]" />
                <figcaption className="mt-1 text-xs text-text-muted"><b className="text-text">GALLERY {g.index + 1}</b> · {g.size ?? "?"} · {g.durationSec.toFixed(1)}s{g.cameraMove !== "static" ? ` · ${g.cameraMove}` : ""}<br />{g.action}</figcaption>
              </figure>
            ))}
          </div>
        </div>
      )}
      {idea.clips.map((c) => <img key={c.shotId} src={f(c.sheet)} alt={`${c.shotId} frames`} className="mt-2 w-full rounded-[8px]" />)}
      <button onClick={() => setOpen((o) => !o)} className="mt-3 text-sm underline underline-offset-4">{open ? "Hide" : "Show"} ledger ({idea.ledger.filter((x) => x.ok === false).length} failing)</button>
      {open && (
        <table className="mt-2 w-full text-sm">
          <tbody>{idea.ledger.map((x) => (
            <tr key={x.id} className="border-b border-[var(--border)] align-top">
              <td className={`py-1 pr-3 ${x.ok === null ? "text-text-muted" : x.ok ? "text-[#5c5]" : "text-[#f66]"}`}>{x.ok === null ? "–" : x.ok ? "PASS" : "FAIL"}</td>
              <td className="py-1 pr-3">{x.label}</td><td className="py-1 text-text-muted">{x.detail}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <span className="text-sm text-text-muted">Would I post this?</span>
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} onClick={() => void rate(n)} aria-pressed={idea.rating?.rating === n} className={`pill h-8 w-9 justify-center text-sm ${idea.rating?.rating === n ? "pill-solid" : "pill-glass"}`}>{n}</button>
        ))}
        <span className="ml-3 text-sm text-text-muted">Flow ok?</span>
        {([true, false] as const).map((ok) => (
          <button key={String(ok)} onClick={() => void flow(ok)} aria-pressed={idea.rating?.flowOk === ok} className={`pill h-8 w-10 justify-center text-sm ${idea.rating?.flowOk === ok ? "pill-solid" : "pill-glass"}`}>{ok ? "y" : "n"}</button>
        ))}
        <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What's wrong / right (saved with the rating)" aria-label="Rating notes" className={`${input} min-w-[260px] flex-1`} />
      </div>
    </section>
  );
}

/** Private comparison videos (uploaded by hand from public galleries). Never shown outside this page. */
function Gallery({ items, ideas, onChange }: { items: GoldenGalleryItem[]; ideas: GoldenIdeaRun[]; onChange: () => void }) {
  const [source, setSource] = useState("Keyframe gallery");
  const [description, setDescription] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const upload = async (file: File | undefined) => {
    if (!file) return;
    try {
      const { id, uploadUrl, contentType } = await adminApi.goldenGalleryUpload(file, source, description);
      await putWithProgress(uploadUrl, file, contentType, setProgress);
      await adminApi.goldenGalleryComplete(id);
      setDescription("");
      toast.success("Uploaded");
      onChange();
    } catch (e) { toast.error((e as Error).message); } finally { setProgress(null); }
  };
  return (
    <section className="mt-14">
      <h2 className="text-lg font-medium">Gallery comparisons <span className="text-sm font-normal text-text-muted">private to this page · {items.length} / 6 for the launch bar (win or tie on ≥ 3)</span></h2>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <select aria-label="Source" value={source} onChange={(e) => setSource(e.target.value)} className={`${input} w-auto`}>
          <option>Keyframe gallery</option><option>Higgsfield gallery</option>
        </select>
        <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What the scene is (optional)" aria-label="Description" className={`${input} min-w-[260px] flex-1`} />
        <label className="pill pill-solid cursor-pointer">{progress === null ? "Upload video" : `${Math.round(progress * 100)}%`}
          <input type="file" accept="video/mp4,video/quicktime,video/webm" className="sr-only" onChange={(e) => void upload(e.target.files?.[0])} />
        </label>
      </div>
      <div className="mt-6 grid gap-6 sm:grid-cols-2">
        {items.map((g) => (
          <div key={g.id} className="rounded-[var(--radius)] border border-[var(--border)] p-4">
            <video src={g.url} controls preload="none" className="max-h-[420px] w-full rounded-[10px] bg-black" />
            <p className="mt-2 text-sm">{g.source}{g.description ? ` · ${g.description}` : ""}</p>
            <div className="mt-2 flex items-center gap-2 text-sm">
              <span className="text-text-muted">Compare with</span>
              <select aria-label="Golden idea" value={g.ideaId ?? ""} onChange={(e) => void adminApi.goldenGalleryEdit(g.id, { ideaId: e.target.value || null }).then(onChange)} className={`${input} w-auto`}>
                <option value="">(idea not written yet)</option>
                {ideas.filter((i) => i.kind === "gallery").map((i) => <option key={i.ideaId} value={i.ideaId}>{i.title}</option>)}
              </select>
              <button onClick={() => void adminApi.goldenGalleryRemove(g.id).then(onChange)} className="ml-auto text-text-muted underline">Remove</button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
