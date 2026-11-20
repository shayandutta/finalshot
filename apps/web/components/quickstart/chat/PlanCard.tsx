"use client";
import { appearanceText, checkShotList, deliveredSeconds, estimatePlanCredits, ShotListSchema, usd, type ChatMessage, type OutputLimits, type PlanEstimate, type ShotList } from "@frameloop/shared";
import { Check, Clock, Crop, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { ShotCard } from "../ShotCard";

type Shot = ShotList["shots"][number];

/**
 * Review before spending: serif title, chips, the director's paragraph, then
 * "Approve · price · time" and "Edit" (the shot list opens inside the card).
 * After approval the actions fold into one muted line; a replaced plan says "Updated below".
 */
export function PlanCard({ msg, aspect, limits, estimate, live, status, balance, onSave, onApprove, onMakeFictional }: {
  msg: ChatMessage; aspect: string; limits?: OutputLimits; estimate?: PlanEstimate | null; live: boolean; status: string; balance: number | null;
  onSave: (plan: ShotList) => Promise<void>; onApprove: () => Promise<void>; onMakeFictional?: (names: string[]) => Promise<void>;
}) {
  const plan = msg.plan!;
  const [edit, setEdit] = useState(false);
  const [draft, setDraft] = useState<ShotList>(plan);
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft(plan), [plan]);
  const credits = edit ? estimatePlanCredits(draft) : estimate?.credits ?? msg.estimate ?? estimatePlanCredits(plan);
  const total = plan.shots.reduce((s, x) => s + x.durationSec, 0);
  const tooLow = balance !== null && balance < credits;
  const parsed = ShotListSchema.safeParse(draft);
  const problems = parsed.success ? checkShotList(parsed.data) : parsed.error.issues.map((i) => i.message);
  const setShots = (shots: Shot[]) => setDraft({ ...draft, shots: shots.map((s, i) => ({ ...s, order: i + 1 })) });
  // never promise more than the video provider delivers (free Kaggle caps clips, smoke mode)
  const real = limits ? deliveredSeconds(plan, limits) : total;
  const shortBy = total - real >= 1;
  const why = limits?.smokeClipSec ? `Test mode is on (KAGGLE_SMOKE=true): every clip is ~${limits.smokeClipSec.toFixed(1)}s.` : limits?.maxClipSec ? `The video model makes clips of up to ${limits.maxClipSec}s.` : "";
  const approved = live && (status === "generating" || status === "done");
  const price = estimate ? (estimate.free ? "free" : `~${usd(estimate.usd)}`) : `~${credits} credits`;
  const time = estimate ? ` · ~${estimate.minutes} min` : "";
  const paragraph = plan.shots.length === 1 ? plan.shots[0]!.action : plan.logline ?? plan.shots.map((s) => s.action).slice(0, 2).join(" ");
  const chip = "inline-flex items-center gap-1.5 text-[14px] text-[#9A9A9A]";

  return (
    <section className={`w-full overflow-hidden rounded-[8px] border border-[#1F1F1F] bg-[#0C0C0C] motion-safe:animate-[rise_250ms_ease-out] ${msg.superseded ? "opacity-55" : ""}`} aria-label="Plan">
      <div className="px-7 pb-6 pt-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 className="font-serif text-[36px] leading-[1.1]">{plan.title}</h2>
        <div className="flex flex-wrap items-center gap-4 pt-2">
          {msg.superseded && <span className={chip}>Updated below</span>}
          {limits?.smokeClipSec && <span className="inline-flex items-center rounded-full border border-[#FF5A5A] bg-[#FF5A5A]/15 px-3 py-1 text-[13px] font-semibold tracking-wide text-[#FF5A5A]" title="KAGGLE_SMOKE=true: tiny test clips (17 frames, 8 steps). Set KAGGLE_SMOKE=false in .env for real runs.">TEST MODE</span>}
          <span className={chip}><Clock size={14} aria-hidden /> {total}s</span>
          <span className={chip}><Crop size={14} aria-hidden /> {aspect}</span>
        </div>
      </div>
      <p className="mt-5 text-[15.5px] leading-[1.75] text-[#D0D0D0]">{paragraph}</p>
      {(plan.locks?.length ?? 0) > 0 && (
        <div className="mt-4" aria-label="Your instructions">
          <p className="text-[13px] text-[#8A8A8A]">Your instructions, kept word for word</p>
          <ul className="mt-2 flex flex-wrap gap-2">
            {plan.locks!.map((l, i) => <li key={i} className="rounded-full border border-[#2A2A2A] px-3 py-1 text-[13px] text-[#CFCFCF]" title={l.kind.replace("_", " ")}>{l.text}</li>)}
          </ul>
        </div>
      )}
      {(plan.realPeople?.length ?? 0) > 0 && live && !msg.superseded && (
        <div role="note" className="mt-4 flex flex-wrap items-center gap-3 rounded-[6px] border border-[#F5A524]/40 bg-[#F5A524]/10 px-3.5 py-3 text-[14px] text-[#F5C46B]">
          <span className="flex-1">We only make films with fictional people ({plan.realPeople!.join(", ")}). Want me to make them fictional?</span>
          {onMakeFictional && <button onClick={() => void onMakeFictional(plan.realPeople!)} className="h-9 rounded-[6px] bg-[#EDEDED] px-4 text-[13px] font-medium text-black hover:bg-white">Make them fictional</button>}
        </div>
      )}
      {shortBy && !msg.superseded && (
        <p role="note" className="mt-4 flex items-start gap-2 rounded-xl border border-[#F5A524]/40 bg-[#F5A524]/10 px-3.5 py-2.5 text-[14px] text-[#F5C46B]">
          <TriangleAlert size={15} className="mt-0.5 shrink-0" aria-hidden />
          <span>Planned {total}s, but the film will be about {real}s. {why} Use paid mode for full-length clips.</span>
        </p>
      )}

      {edit && (
        <div className="mt-5 grid gap-3 md:grid-cols-2">
          {draft.shots.map((shot, i) => (
            <ShotCard key={shot.id} shot={shot} index={i} count={draft.shots.length} list={draft}
              onChange={(patch) => setShots(draft.shots.map((s, j) => (j === i ? { ...s, ...patch } : s)))}
              onMove={(d) => { const n = [...draft.shots]; [n[i], n[i + d]] = [n[i + d]!, n[i]!]; setShots(n); }}
              onRemove={() => setShots(draft.shots.filter((_, j) => j !== i))} />
          ))}
          {draft.characters.length > 0 && (
            <p className="text-[13px] text-[#8A8A8A] md:col-span-2">
              Cast: {draft.characters.map((c) => <span key={c.id} className="mr-3 cursor-help underline decoration-dotted" title={c.appearance ? appearanceText(c.appearance) : c.description}>{c.name}</span>)}
            </p>
          )}
        </div>
      )}

      </div>
      {live && !msg.superseded && (
        <div className="border-t border-[#1A1A1A] px-7 py-5">
          {approved ? (
            <p className="flex items-center gap-2 text-[14px] text-[#8A8A8A]"><Check size={14} aria-hidden /> Approved · {status === "done" ? "generated" : "generating"}</p>
          ) : edit ? (
            <div className="flex flex-wrap items-center gap-4">
              <button disabled={busy || problems.length > 0} onClick={async () => { setBusy(true); try { await onSave(draft); setEdit(false); } finally { setBusy(false); } }} className="h-11 rounded-[6px] bg-[#EDEDED] px-5 text-[15px] font-medium text-black disabled:opacity-40">Save plan</button>
              <button onClick={() => { setDraft(plan); setEdit(false); }} className="text-[15px] text-[#8A8A8A] hover:text-[#EDEDED]">Cancel</button>
              {problems[0] && <span className="text-[14px] text-[#FF5A5A]">{problems[0]}</span>}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-5">
              <button
                disabled={busy || status !== "ready" || (plan.realPeople?.length ?? 0) > 0}
                title={tooLow ? `You have ${balance} credits; this needs ~${credits}` : `~${credits} credits`}
                onClick={async () => { setBusy(true); try { await onApprove(); } finally { setBusy(false); } }}
                className="h-11 rounded-[6px] bg-[#EDEDED] px-5 text-[15px] font-medium text-black hover:bg-white disabled:opacity-50"
              >
                {busy ? "Approving…" : `Approve · ${price}${time}`}
              </button>
              {status === "ready" && <button onClick={() => setEdit(true)} className="h-11 rounded-[6px] border border-[#2A2A2A] px-5 text-[15px] text-[#EDEDED] hover:bg-[#161616]">Edit</button>}
              {tooLow && <span className="text-[14px] text-[#F5A524]">Needs ~{credits} credits, you have {balance}</span>}
              {estimate?.regenerate !== undefined && (
                <span className="text-[14px] text-[#8A8A8A]">{estimate.regenerate === 0 ? "Nothing changed: everything is reused" : `Regenerates ${estimate.regenerate} · reuses ${estimate.reused}`}</span>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
