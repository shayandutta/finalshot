"use client";
import { appearanceText, checkShotList, deliveredSeconds, estimatePlanCredits, ShotListSchema, type ChatMessage, type OutputLimits, type ShotList } from "@frameloop/shared";
import { TriangleAlert } from "lucide-react";
import { Clock, Crop, Film, Workflow } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ShotCard } from "../ShotCard";

type Shot = ShotList["shots"][number];

/** Review before spending: title, chips, logline, expandable/editable shot list, Approve & generate. */
export function PlanCard({ msg, projectId, aspect, limits, live, status, balance, onSave, onApprove }: {
  msg: ChatMessage; projectId: string; aspect: string; limits?: OutputLimits; live: boolean; status: string; balance: number | null;
  onSave: (plan: ShotList) => Promise<void>; onApprove: () => Promise<void>;
}) {
  const plan = msg.plan!;
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState(false);
  const [draft, setDraft] = useState<ShotList>(plan);
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft(plan), [plan]);
  const estimate = edit ? estimatePlanCredits(draft) : msg.estimate ?? estimatePlanCredits(plan);
  const total = plan.shots.reduce((s, x) => s + x.durationSec, 0);
  // never let the plan promise more than the video provider will deliver
  const real = limits ? deliveredSeconds(plan, limits) : total;
  const shortBy = total - real >= 1;
  const why = limits?.smokeClipSec
    ? `Kaggle smoke-test mode is on (KAGGLE_SMOKE=true): every clip is ~${limits.smokeClipSec.toFixed(1)}s.`
    : limits?.maxClipSec ? `Free Kaggle mode caps each clip at ${limits.maxClipSec}s.` : "";
  const tooLow = balance !== null && balance < estimate;
  const parsed = ShotListSchema.safeParse(draft);
  const problems = parsed.success ? checkShotList(parsed.data) : parsed.error.issues.map((i) => i.message);
  const setShots = (shots: Shot[]) => setDraft({ ...draft, shots: shots.map((s, i) => ({ ...s, order: i + 1 })) });
  const chip = "inline-flex items-center gap-1.5 rounded-full border border-[#242424] px-2.5 py-1 text-[13px] text-[#8A8A8A]";

  return (
    <section className={`w-full rounded-xl border border-[#242424] bg-[#0C0C0C] p-6 motion-safe:animate-[rise_250ms_ease-out] ${msg.superseded ? "opacity-50" : ""}`} aria-label="Plan">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 className="font-serif text-[44px] leading-none">{plan.title}</h2>
        <div className="flex flex-wrap gap-1.5">
          {msg.superseded && <span className={chip}>Superseded</span>}
          {limits?.smokeClipSec && <span className="inline-flex items-center rounded-full border border-[#FF5A5A] bg-[#FF5A5A]/15 px-2.5 py-1 text-[13px] font-semibold tracking-wide text-[#FF5A5A]" title="KAGGLE_SMOKE=true: tiny test clips (17 frames, 8 steps). Set KAGGLE_SMOKE=false in .env for real runs.">TEST MODE</span>}
          <span className={chip}><Clock size={13} aria-hidden /> {total}s</span>
          <span className={chip}><Crop size={13} aria-hidden /> {aspect}</span>
          <span className={chip}><Film size={13} aria-hidden /> {plan.shots.length} shots</span>
        </div>
      </div>
      {plan.logline && <p className="mt-4 line-clamp-3 text-[18px] text-[#BDBDBD]">{plan.logline}</p>}
      {shortBy && (
        <p role="note" className="mt-4 flex items-start gap-2 rounded-lg border border-[#F5A524]/40 bg-[#F5A524]/10 px-3 py-2 text-[14px] text-[#F5C46B]">
          <TriangleAlert size={15} className="mt-0.5 shrink-0" aria-hidden />
          <span>Planned {total}s, but the film will be about {real}s. {why} Use paid mode (PROVIDER_MODE=paid) for full-length clips.</span>
        </p>
      )}

      <button onClick={() => setOpen((o) => !o)} aria-expanded={open || edit} className="mt-5 text-sm text-[#8A8A8A] hover:text-[#EDEDED]">{open || edit ? "Hide shot list" : "Shot list"} ▾</button>
      {(open || edit) && !edit && (
        <ol className="mt-3 divide-y divide-[#1A1A1A]">
          {plan.shots.map((s) => (
            <li key={s.id} className="flex items-center gap-3 py-2 text-[14px]">
              <span className="w-6 font-mono text-[#8A8A8A]">{s.order}</span>
              <span className={chip}>{s.camera.replace("_", " ")}</span>
              {s.characterIds.map((id) => {
                const c = plan.characters.find((x) => x.id === id);
                // tooltip: the locked appearance (older plans: the description)
                const look = c ? (c.appearance ? appearanceText(c.appearance) : c.description) : undefined;
                return <span key={id} className={`${chip} cursor-help`} title={look} aria-label={look ? `${c?.name ?? id}. ${look}` : undefined}>{c?.name ?? id}</span>;
              })}
              <span className="min-w-0 flex-1 truncate">{s.action}</span>
              <span className="font-mono text-[#8A8A8A]">{s.durationSec}s</span>
            </li>
          ))}
        </ol>
      )}
      {edit && (
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          {draft.shots.map((shot, i) => (
            <ShotCard key={shot.id} shot={shot} index={i} count={draft.shots.length} list={draft}
              onChange={(patch) => setShots(draft.shots.map((s, j) => (j === i ? { ...s, ...patch } : s)))}
              onMove={(d) => { const n = [...draft.shots]; [n[i], n[i + d]] = [n[i + d]!, n[i]!]; setShots(n); }}
              onRemove={() => setShots(draft.shots.filter((_, j) => j !== i))} />
          ))}
        </div>
      )}

      {live && (
        <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-[#1A1A1A] pt-5">
          {edit ? (
            <>
              <button disabled={busy || problems.length > 0} onClick={async () => { setBusy(true); try { await onSave(draft); setEdit(false); } finally { setBusy(false); } }} className="h-11 rounded-full bg-[#EDEDED] px-5 font-medium text-black disabled:opacity-40">Save plan · ~{estimate} credits</button>
              <button onClick={() => { setDraft(plan); setEdit(false); }} className="text-sm text-[#8A8A8A] hover:text-[#EDEDED]">Cancel</button>
              {problems[0] && <span className="text-sm text-[#FF5A5A]">{problems[0]}</span>}
            </>
          ) : (
            <>
              <button
                disabled={busy || status === "generating"}
                title={tooLow ? `You have ${balance} credits; this needs ~${estimate}` : undefined}
                onClick={async () => { setBusy(true); try { await onApprove(); } finally { setBusy(false); } }}
                className={`h-11 rounded-full px-5 font-medium text-black ${tooLow ? "bg-[#EDEDED]/50" : "bg-[#EDEDED]"} disabled:opacity-60`}
              >
                {status === "generating" ? "Generating…" : `Approve & generate · ~${estimate} credits`}
              </button>
              <Link href={`/projects/${projectId}`} className="inline-flex h-11 items-center gap-2 rounded-full border border-[#2A2A2A] px-5 text-[15px]"><Workflow size={15} aria-hidden /> Open Canvas</Link>
              {status === "ready" && <button onClick={() => setEdit(true)} className="text-sm text-[#8A8A8A] hover:text-[#EDEDED]">Edit plan</button>}
            </>
          )}
        </div>
      )}
    </section>
  );
}
