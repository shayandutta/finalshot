"use client";
import { checkShotList, ShotListSchema, storyboardView, type ShotList, type StoryboardShot } from "@frameloop/shared";
import { Check, Clapperboard, LayoutGrid, Pencil, RotateCcw, Square, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { api, type Session } from "@/lib/api";
import { useProject } from "@/lib/useProject";
import { price, useCostPreview } from "@/lib/useCostPreview";
import { ShotCard } from "../ShotCard";
import { ClipTakes } from "./ClipTakes";

/**
 * Part D, Director mode: the keyframe storyboard, approved BEFORE any video. One tile per shot: its keyframe,
 * Approve / Redo, and Edit (every Shot Spec v2 field; "Save & redo" makes a new take of that keyframe only).
 * Once the film exists, each shot also offers "Retake clip" (ClipTakes: a new take of its video, picked side by side).
 * "Animate approved shots" is the only path to video; "Cancel film" stops everything queued or running.
 * What each tile offers is decided by storyboardView() in @frameloop/shared (tested there).
 */
export function StoryboardCard({ session, onSession }: { session: Session; onSession: (s: Session) => void }) {
  const { project, messages, refresh } = useProject(session.projectId);
  const plan = session.plan!;
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<ShotList>(plan);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { if (!editing) setDraft(plan); }, [plan, editing]);
  const cost = useCostPreview(session.projectId, project?.nodes);
  // price before spend: Animate's own price (the clips it starts, the film once every shot is in), from the API's dry run
  const animatePrice = cost.loading ? "pricing…" : cost.failed || !cost.preview?.animate ? null : price(cost.preview.animate.usd);
  const view = useMemo(() => storyboardView(plan, project?.nodes ?? []), [plan, project?.nodes]);
  const ratio = session.aspect.replace(":", " / ");
  // "Retake clip" is offered once the film exists
  const filmExists = (project?.nodes ?? []).some((n) => n.type === "final_film" && !!n.outputUrl);
  const parsed = ShotListSchema.safeParse(draft);
  const problems = parsed.success ? checkShotList(parsed.data) : parsed.error.issues.map((i) => i.message);

  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    try { await fn(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); void refresh(); }
  };
  const approve = (s: StoryboardShot, yes: boolean) => run(`approve-${s.shotId}`, async () => { await api.setApproval(s.keyframe!.id, yes ? true : null); });
  // one request for every keyframe ready for review; approval only, Animate still starts the videos
  const approvable = view.shots.filter((s) => s.canApprove).length;
  const approveAll = () => run("approve-all", async () => {
    const r = await api.approveAllKeyframes(session.projectId);
    toast.success(`Approved ${r.approved.length} keyframe(s)${r.skipped.length ? `; ${r.skipped.length} not ready yet` : ""}`);
  });
  const redo = (s: StoryboardShot) => run(`redo-${s.shotId}`, async () => { await api.redoKeyframe(s.keyframe!.id); toast.success(`Shot ${s.order}: new keyframe on the way`); });
  const save = (s: StoryboardShot, thenRedo: boolean) => run(`save-${s.shotId}`, async () => {
    onSession(await api.editPlan(session.id, draft));
    setEditing(null);
    if (thenRedo) { await refresh(); await api.redoKeyframe(s.keyframe!.id); toast.success(`Shot ${s.order}: saved, new keyframe on the way`); }
    else toast.success("Saved. Redo the keyframe to see it.");
  });
  const animate = () => run("animate", async () => {
    const r = await api.animate(session.id);
    onSession(r);
    toast.success(`Animating ${r.animated} shot(s)${r.filmQueued ? "; the film is cut when they finish" : ""}`);
  });
  const cancel = () => run("cancel", async () => {
    if (!window.confirm("Cancel the film? Everything queued or running stops now.")) return;
    const r = await api.cancelFilm(session.id);
    onSession(r);
    toast.success(r.cancelled ? `Cancelled ${r.cancelled} job(s)` : "Nothing was running");
  });

  return (
    <section className="w-full overflow-hidden rounded-[12px] border border-line bg-ink motion-safe:animate-[rise_250ms_ease-out]" aria-label="Storyboard">
      <header className="flex items-center gap-3 border-b border-line px-4 py-3">
        <LayoutGrid size={16} className="text-bone/80" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="font-serif text-[20px] leading-tight">Storyboard</p>
          <p className="text-[12px] text-smoke">{view.approved} of {view.total} keyframes approved · approve or redo each one, then animate</p>
        </div>
        {approvable > 0 && (
          <button disabled={!!busy} onClick={() => void approveAll()} title="Approves every keyframe ready for review; no video starts until you animate"
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-[6px] bg-bone px-2.5 text-[12px] font-medium text-kohl hover:opacity-90 disabled:opacity-40">
            <Check size={12} aria-hidden /> {busy === "approve-all" ? "Approving…" : `Approve all (${approvable})`}
          </button>
        )}
      </header>

      <div className="grid gap-3 p-4 sm:grid-cols-2">
        {view.shots.map((s) => {
          const shot = plan.shots.find((x) => x.id === s.shotId)!;
          const draftShot = draft.shots.find((x) => x.id === s.shotId);
          const kf = s.keyframe;
          const failed = kf?.status === "failed";
          const status = !kf ? "not built" : s.working ? "making the keyframe" : failed ? `failed${messages[kf.id] ? `: ${messages[kf.id]}` : ""}` : s.approved ? "approved" : kf.status === "stale" ? "changed, redo to see it" : kf.status === "succeeded" ? "waiting for your review" : kf.status;
          const videoNote = s.video && ["queued", "running", "waiting_quota"].includes(s.video.status) ? "animating" : s.video?.status === "succeeded" ? "animated" : null;
          return (
            <article key={s.shotId} className={`rounded-[10px] border ${s.approved ? "border-saffron/60" : "border-line"} bg-kohl/40`} aria-label={`Storyboard shot ${s.order}`}>
              <div className="relative overflow-hidden rounded-t-[10px] bg-kohl" style={{ aspectRatio: ratio }}>
                {kf?.outputUrl
                  // eslint-disable-next-line @next/next/no-img-element
                  ? <img src={kf.outputUrl} alt={`Shot ${s.order} keyframe`} className={`h-full w-full object-cover ${kf.status === "stale" ? "opacity-50" : ""}`} />
                  : <div className={`h-full w-full ${s.working ? "shimmer" : ""}`} />}
                <span className="absolute left-2 top-2 rounded-full bg-kohl/80 px-2 py-0.5 font-mono text-[11px] text-bone">SH {String(s.order).padStart(2, "0")}</span>
                {s.approved && <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full bg-saffron px-2 py-0.5 text-[11px] font-medium text-kohl"><Check size={11} aria-hidden /> Approved</span>}
              </div>
              <div className="space-y-2 p-3">
                <p className="line-clamp-2 text-[13px] text-bone/85">{shot.action}</p>
                <p className={`text-[12px] ${failed ? "text-bad" : "text-smoke"}`}>{status}{videoNote ? ` · ${videoNote}` : ""}</p>
                <div className="flex flex-wrap gap-2">
                  {s.approved
                    ? <button disabled={!!busy} onClick={() => void approve(s, false)} className="inline-flex h-8 items-center gap-1 rounded-[6px] border border-line-strong px-2.5 text-[12px] hover:bg-ink-2 disabled:opacity-50"><X size={12} aria-hidden /> Unapprove</button>
                    : <button disabled={!!busy || !s.canApprove} onClick={() => void approve(s, true)} className="inline-flex h-8 items-center gap-1 rounded-[6px] bg-bone px-2.5 text-[12px] font-medium text-kohl hover:opacity-90 disabled:opacity-40"><Check size={12} aria-hidden /> Approve</button>}
                  <button disabled={!!busy || !s.canRedo} onClick={() => void redo(s)} className="inline-flex h-8 items-center gap-1 rounded-[6px] border border-line-strong px-2.5 text-[12px] hover:bg-ink-2 disabled:opacity-40"><RotateCcw size={12} aria-hidden /> Redo</button>
                  <button disabled={!!busy || (editing !== null && editing !== s.shotId)} onClick={() => { setDraft(plan); setEditing(editing === s.shotId ? null : s.shotId); }} aria-expanded={editing === s.shotId}
                    className="inline-flex h-8 items-center gap-1 rounded-[6px] border border-line-strong px-2.5 text-[12px] hover:bg-ink-2 disabled:opacity-40"><Pencil size={12} aria-hidden /> Edit</button>
                </div>
              </div>
              {s.video && <ClipTakes videoId={s.video.id} videoStatus={s.video.status} filmExists={filmExists} order={s.order} ratio={ratio} onChanged={() => void refresh()} />}
              {editing === s.shotId && draftShot && (
                <div className="border-t border-line p-3">
                  <ShotCard shot={draftShot} index={s.order - 1} count={draft.shots.length} list={draft} fixedOrder openSpec sessionId={session.id}
                    onChange={(patch) => setDraft({ ...draft, shots: draft.shots.map((x) => (x.id === s.shotId ? { ...x, ...patch } : x)) })}
                    onListChange={setDraft} />
                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <button disabled={!!busy || problems.length > 0 || !s.canRedo} onClick={() => void save(s, true)} className="h-9 rounded-[6px] bg-bone px-3 text-[13px] font-medium text-kohl disabled:opacity-40">Save &amp; redo</button>
                    <button disabled={!!busy || problems.length > 0} onClick={() => void save(s, false)} className="h-9 rounded-[6px] border border-line-strong px-3 text-[13px] disabled:opacity-40">Save</button>
                    <button onClick={() => setEditing(null)} className="text-[13px] text-smoke hover:text-bone">Cancel</button>
                    {problems[0] && <span className="text-[12px] text-bad">{problems[0]}</span>}
                  </div>
                </div>
              )}
            </article>
          );
        })}
      </div>

      <footer className="flex flex-wrap items-center gap-3 border-t border-line px-4 py-4">
        <button disabled={!!busy || view.animatable === 0 || cost.loading} onClick={() => void animate()} title="Videos are made only for shots whose keyframe you approved"
          className="inline-flex h-10 items-center gap-1.5 rounded-[6px] bg-bone px-4 text-[14px] font-medium text-kohl hover:opacity-90 disabled:opacity-40">
          <Clapperboard size={15} aria-hidden /> {busy === "animate" ? "Starting…" : `Animate approved shots (${view.animatable})${animatePrice ? ` · ${animatePrice}` : ""}`}
        </button>
        {view.anyInFlight && (
          <button disabled={busy === "cancel"} onClick={() => void cancel()} className="inline-flex h-10 items-center gap-1.5 rounded-[6px] border border-bad/60 px-4 text-[14px] text-bad hover:bg-bad/10 disabled:opacity-50">
            <Square size={13} aria-hidden /> Cancel film
          </button>
        )}
        {cost.failed && view.animatable > 0 && <span className="text-[12px] text-warn">Couldn't price this right now.</span>}
        {view.approved < view.total && view.animatable > 0 && <span className="text-[12px] text-smoke">The film is cut once every shot is approved and animated.</span>}
      </footer>
    </section>
  );
}
