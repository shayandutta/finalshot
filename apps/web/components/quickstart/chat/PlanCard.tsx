"use client";
import { appearanceText, checkShotList, deliveredSeconds, estimatePlanCredits, ShotListSchema, usd, type ChatMessage, type OutputLimits, type PlanEstimate, type PreflightOption, type PreflightQuestion, type ShotList } from "@frameloop/shared";
import { Check, Clock, Crop, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { ShotCard } from "../ShotCard";
import { QuestionCard } from "./QuestionCard";

type Shot = ShotList["shots"][number];

/**
 * Review before spending: serif title, chips, the director's paragraph, then
 * "Approve · price · time" and "Edit" (the shot list opens inside the card).
 * After approval the actions fold into one muted line; a replaced plan says "Updated below".
 */
export function PlanCard({ msg, aspect, limits, estimate, live, status, balance, onSave, onApprove, onMakeFictional, onAnswer, onFix, sessionId }: {
  msg: ChatMessage; aspect: string; limits?: OutputLimits; estimate?: PlanEstimate | null; live: boolean; status: string; balance: number | null;
  onSave: (plan: ShotList) => Promise<void>; onApprove: () => Promise<void>; onMakeFictional?: (names: string[]) => Promise<void>;
  /** Round 2c: the planner's own questions (and the place photo vs the text) on the card; a problem left after the repairs */
  onAnswer?: (q: PreflightQuestion, o: PreflightOption, i: number) => Promise<void>; onFix?: (problem: string) => Promise<void>;
  /** gap #20: the session, for a card's "Use my performance" */
  sessionId?: string;
}) {
  const [kept, setKept] = useState<string[]>([]);
  const problemsLeft = (msg.problems ?? []).filter((p) => !kept.includes(p));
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
  // never promise more than the video provider delivers (Modal caps clips)
  const real = limits ? deliveredSeconds(plan, limits) : total;
  const shortBy = total - real >= 1;
  const why = limits?.maxClipSec ? `The video model makes clips of up to ${limits.maxClipSec}s.` : "";
  const approved = live && (status === "generating" || status === "done");
  // price before spend (one unit, USD): Approve makes references + keyframes only, so it shows THAT price; the whole film
  // (videos are priced again on Animate) is a muted line under it
  const price = !estimate ? null : estimate.approveUsd !== undefined ? `~${usd(estimate.approveUsd)}` : estimate.free ? "free" : null;
  const filmLine = estimate && !estimate.free && estimate.usd > 0 ? `Whole film about ~${usd(estimate.usd)} · ~${estimate.minutes} min (the videos are priced again at Animate)` : estimate ? `Whole film ~${estimate.minutes} min` : null;
  const paragraph = plan.shots.length === 1 ? plan.shots[0]!.action : plan.logline ?? plan.shots.map((s) => s.action).slice(0, 2).join(" ");
  const chip = "inline-flex items-center gap-1.5 text-[14px] text-smoke";

  return (
    <section className={`w-full overflow-hidden rounded-[12px] border border-line bg-ink motion-safe:animate-[rise_250ms_ease-out] ${msg.superseded ? "opacity-55" : ""}`} aria-label="Plan">
      <div className="px-7 pb-6 pt-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 className="font-serif text-[36px] leading-[1.1]">{plan.title}</h2>
        <div className="flex flex-wrap items-center gap-4 pt-2">
          {msg.superseded && <span className={chip}>Updated below</span>}
          <span className={chip}><Clock size={14} aria-hidden /> {total}s</span>
          <span className={chip}><Crop size={14} aria-hidden /> {aspect}</span>
        </div>
      </div>
      <p className="mt-5 text-[15.5px] leading-[1.75] text-bone/85">{paragraph}</p>
      {plan.concept && (
        // Part 1: the concept the user picked, held as constraints by the story, script and shots
        <p className="mt-3 text-[13px] text-smoke" title={`World rule: ${plan.concept.worldRule}\nTransitions: ${plan.concept.transitionLanguage}\nPayoff: ${plan.concept.payoff}`}>
          Concept: <span className="text-bone/80">{plan.concept.title}</span> · {plan.concept.device.replace(/_/g, " ")} · anchor: {plan.concept.anchorObject}
        </p>
      )}
      {(plan.locks?.length ?? 0) > 0 && (
        <div className="mt-4" aria-label="Your instructions">
          <p className="text-[13px] text-smoke">Your instructions, kept word for word</p>
          <ul className="mt-2 flex flex-wrap gap-2">
            {plan.locks!.map((l, i) => <li key={i} className="rounded-full border border-line-strong px-3 py-1 text-[13px] text-bone/80" title={l.kind.replace("_", " ")}>{l.text}</li>)}
          </ul>
        </div>
      )}
      {(plan.realPeople?.length ?? 0) > 0 && live && !msg.superseded && (
        <div role="note" className="mt-4 flex flex-wrap items-center gap-3 rounded-[6px] border border-warn/40 bg-warn/10 px-3.5 py-3 text-[14px] text-warn">
          <span className="flex-1">Real people named ({plan.realPeople!.join(", ")}): their face only with their permission. Use your own photo of them when you approve, or make them invented characters.</span>
          {onMakeFictional && <button onClick={() => void onMakeFictional(plan.realPeople!)} className="h-9 rounded-[6px] bg-bone px-4 text-[13px] font-medium text-kohl hover:opacity-90">Make them fictional</button>}
        </div>
      )}
      {live && !msg.superseded && problemsLeft.length > 0 && (
        // Round 2c: a check still failing after the repairs is marked here, never a failed plan
        <div role="note" className="mt-4 space-y-2 rounded-[6px] border border-warn/40 bg-warn/10 px-3.5 py-3 text-[14px] text-warn">
          {problemsLeft.map((p) => (
            <div key={p} className="flex flex-wrap items-center gap-3">
              <span className="flex-1">{p}</span>
              {onFix && <button onClick={() => void onFix(p)} className="h-8 rounded-[6px] bg-bone px-3.5 text-[13px] font-medium text-kohl hover:opacity-90">Fix it</button>}
              <button onClick={() => setKept((k) => [...k, p])} className="h-8 rounded-[6px] border border-line-strong px-3.5 text-[13px] text-bone hover:bg-ink-2">Keep it</button>
            </div>
          ))}
        </div>
      )}
      {live && !msg.superseded && (msg.questions?.length ?? 0) > 0 && onAnswer && (
        <div className="mt-4"><QuestionCard compact title="A question about your idea" questions={msg.questions!} onPick={onAnswer} /></div>
      )}
      {shortBy && !msg.superseded && (
        <p role="note" className="mt-4 flex items-start gap-2 rounded-xl border border-warn/40 bg-warn/10 px-3.5 py-2.5 text-[14px] text-warn">
          <TriangleAlert size={15} className="mt-0.5 shrink-0" aria-hidden />
          <span>Planned {total}s, but the film will be about {real}s. {why} Use paid mode for full-length clips.</span>
        </p>
      )}

      {edit && (
        <div className="mt-5 grid gap-3 md:grid-cols-2">
          {draft.shots.map((shot, i) => (
            <ShotCard key={shot.id} shot={shot} index={i} count={draft.shots.length} list={draft} sessionId={sessionId}
              onChange={(patch) => setShots(draft.shots.map((s, j) => (j === i ? { ...s, ...patch } : s)))}
              onListChange={setDraft}
              onMove={(d) => { const n = [...draft.shots]; [n[i], n[i + d]] = [n[i + d]!, n[i]!]; setShots(n); }}
              onRemove={() => setShots(draft.shots.filter((_, j) => j !== i))} />
          ))}
          {draft.characters.length > 0 && (
            <p className="text-[13px] text-smoke md:col-span-2">
              Cast: {draft.characters.map((c) => <span key={c.id} className="mr-3 cursor-help underline decoration-dotted" title={c.appearance ? appearanceText(c.appearance) : c.description}>{c.name}</span>)}
            </p>
          )}
        </div>
      )}

      </div>
      {live && !msg.superseded && (
        <div className="border-t border-line px-7 py-5">
          {approved ? (
            <p className="flex items-center gap-2 text-[14px] text-smoke"><Check size={14} aria-hidden /> Approved · storyboard below</p>
          ) : edit ? (
            <div className="flex flex-wrap items-center gap-4">
              <button disabled={busy} onClick={async () => { setBusy(true); try { await onSave(draft); setEdit(false); } finally { setBusy(false); } }} className="h-11 rounded-[6px] bg-bone px-5 text-[15px] font-medium text-kohl disabled:opacity-40">Save plan</button>
              <button onClick={() => { setDraft(plan); setEdit(false); }} className="text-[15px] text-smoke hover:text-bone">Cancel</button>
              {problems[0] && <span className="text-[14px] text-bad">{problems[0]}</span>}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-5">
              <button
                disabled={busy || status !== "ready"}
                title="Makes the references and one keyframe per shot. No video yet."
                onClick={async () => { setBusy(true); try { await onApprove(); } finally { setBusy(false); } }}
                className="h-11 rounded-[6px] bg-bone px-5 text-[15px] font-medium text-kohl hover:opacity-90 disabled:opacity-50"
              >
                {busy ? "Approving…" : price ? `Approve · ${price}` : "Approve"}
              </button>
              {status === "ready" && <button onClick={() => setEdit(true)} className="h-11 rounded-[6px] border border-line-strong px-5 text-[15px] text-bone hover:bg-ink-2">Edit</button>}
              {tooLow && <span className="text-[14px] text-warn">Not enough credits left in your allowance to start this film.</span>}
              <span className="w-full text-[13px] text-smoke">Keyframes first: you approve or redo each one, and videos start only when you press Animate.</span>
              {filmLine && <span className="w-full text-[13px] text-smoke">{filmLine}</span>}
              {estimate?.regenerate !== undefined && (
                <span className="text-[14px] text-smoke">{estimate.regenerate === 0 ? "Nothing changed: everything is reused" : `Regenerates ${estimate.regenerate} · reuses ${estimate.reused}`}</span>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
