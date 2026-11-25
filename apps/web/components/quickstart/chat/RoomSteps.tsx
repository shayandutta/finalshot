"use client";
/**
 * WORKFLOWS_PLAN §4i (Phase 6e): the "Room to anywhere" flow in at most three steps, each plain:
 *   1. Who's in it?    pick yourself from the Library (or add yourself), with photo coaching when the face may drift
 *   2. What do you have?  one drop zone (a video, voice recordings, or nothing) + the "What happens?" box below
 *   3. Check the plan   the usual plan card with the estimate, then Make it
 * The input mode (M1-M5) is worked out from what was dropped; one follow-up question at most, as buttons. No jargon.
 */
import { Check, Mic, Upload, Video, X } from "lucide-react";
import Link from "next/link";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { inputsFromDrops, needsFromShots, photoCoach, type CoachPhoto, type Dropped, type FilmInputs, type VideoUseChoice } from "@frameloop/shared";
import { api, type LibraryItemView } from "@/lib/api";

export interface RoomState { actorId?: string; drops: (Dropped & { name: string })[]; videoUse?: VideoUseChoice }

/** The FilmInputs for the session, or the one question still open (the composer shows it instead of sending). */
export function roomInputs(state: RoomState, library: LibraryItemView[], text: string): ReturnType<typeof inputsFromDrops> {
  const actor = library.find((i) => i.id === state.actorId);
  const photos = actor ? [actor.assetId, ...(actor.photos ?? []).map((p) => p.assetId)] : [];
  return inputsFromDrops({ drops: state.drops, text, photos, ...(state.videoUse ? { videoUse: state.videoUse } : {}), transition: true });
}

export function RoomSteps({ library, state, onState, text }: { library: LibraryItemView[]; state: RoomState; onState: (s: RoomState) => void; text: string }) {
  const actors = library.filter((i) => i.kind === "actor");
  const actor = actors.find((a) => a.id === state.actorId);
  const [busy, setBusy] = useState(false);
  // the steps as slides (Phase 6e flow): which one shows, and which way the last move went (+1 forward, -1 back)
  const [step, setStep] = useState(0);
  const [dir, setDir] = useState(1);
  const reduced = useReducedMotion();
  const go = (n: number) => { setDir(n >= step ? 1 : -1); setStep(n); };
  const slide = { enter: (d: number) => (reduced ? { opacity: 0 } : { x: d * 56, opacity: 0 }), center: { x: 0, opacity: 1 }, exit: (d: number) => (reduced ? { opacity: 0 } : { x: -d * 56, opacity: 0 }) };
  const file = useRef<HTMLInputElement>(null);
  // the main photo counts as the front, neutral reference
  const coachPhotos: CoachPhoto[] = actor ? [{ angle: "front", expression: "neutral" }, ...(actor.photos ?? []).map((p) => ({ angle: p.angle as CoachPhoto["angle"], expression: p.expression as CoachPhoto["expression"] }))] : [];
  const talks = state.drops.some((d) => d.kind === "audio" || d.kind === "video") || /\b(?:says?|talks?|tells?|speaks?|recording|vlog)\b/i.test(text);
  const coach = actor ? photoCoach(coachPhotos, needsFromShots([{ facing: "three_quarter", size: "close", talking: talks }, { facing: "left", size: "medium" }])) : null;
  const pending = roomInputs(state, library, text);
  const drop = async (files: FileList | null) => {
    setBusy(true);
    const added: RoomState["drops"] = [];
    try {
      for (const f of Array.from(files ?? [])) {
        const kind = f.type.startsWith("audio/") ? "audio" : f.type.startsWith("video/") ? "video" : null;
        if (!kind) { toast.error("Drop a video (MP4 / MOV) or a voice recording (MP3 / WAV / M4A)"); continue; }
        const a = await api.uploadReference(f);
        added.push({ assetId: a.id, kind, name: f.name, ...(a.durationSec ? { durationSec: a.durationSec } : {}) });
      }
    } catch (e) { toast.error((e as Error).message); } finally {
      if (added.length) onState({ ...state, drops: [...state.drops, ...added] });
      setBusy(false); if (file.current) file.current.value = "";
    }
  };
  const steps = ["Who's in it?", "What do you have?"];
  return (
    <div className="mb-3">
      <div role="tablist" aria-label="Steps" className="mb-2 flex flex-wrap items-center gap-1 px-1 text-[13px]">
        {steps.map((s, i) => (
          <button key={s} type="button" role="tab" aria-selected={step === i} onClick={() => go(i)}
            className={`rounded-full px-2.5 py-1 ${step === i ? "bg-ink-2 font-medium text-bone" : "text-smoke hover:text-bone"}`}>{i + 1}. {s}</button>
        ))}
        <span className="px-2.5 py-1 text-smoke">3. What happens? <span className="text-smoke/80">(the box below)</span></span>
      </div>
      {/* the steps as slides: forward slides in from the right, back from the left (motion answering the click) */}
      <div className="relative overflow-hidden px-1 pb-1">
        <AnimatePresence initial={false} mode="popLayout" custom={dir}>
          <motion.section key={step} role="tabpanel" aria-label={steps[step]} custom={dir} variants={slide} initial="enter" animate="center" exit="exit" transition={{ duration: reduced ? 0 : 0.32, ease: [0.2, 0.7, 0.2, 1] }}>
            {step === 0 ? (
              <>
                <div className="flex flex-wrap gap-2">
                  {actors.map((a) => (
                    <button key={a.id} type="button" aria-pressed={a.id === state.actorId} onClick={() => onState({ ...state, actorId: a.id === state.actorId ? undefined : a.id })}
                      className={`flex items-center gap-2 rounded-full border py-1 pl-1 pr-3 text-[13px] ${a.id === state.actorId ? "border-saffron/70 bg-ink-2 text-bone" : "border-line bg-ink text-bone/80 hover:bg-ink-2"}`}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {a.imageUrl ? <img src={a.imageUrl} alt="" className="h-7 w-7 rounded-full object-cover" /> : <span className="h-7 w-7 rounded-full bg-ink-3" />}
                      {a.name}{a.id === state.actorId && <Check size={13} aria-hidden />}
                    </button>
                  ))}
                  <Link href="/assets" className="flex items-center rounded-full border border-dashed border-line px-3 text-[13px] text-smoke hover:text-bone">Add yourself</Link>
                </div>
                {coach && coach.level !== "ok" && (
                  <div role="status" className={`mt-2 rounded-[12px] border px-3 py-2 text-[13px] ${coach.level === "block" ? "border-bad/60" : "border-line"} bg-ink-2`}>
                    <p className="text-bone">{coach.message}</p>
                    <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-smoke">{coach.checklist.map((c) => <span key={c.label} className={c.ok ? "text-bone/80" : ""}>{c.ok ? "✓" : "✗"} {c.label}</span>)}</p>
                    <p className="mt-1 text-smoke">{coach.tips[0]}</p>
                    <Link href="/assets" className="mt-1.5 inline-block rounded-full bg-bone px-3 py-1 text-[12px] font-medium text-kohl hover:opacity-90">Add photos</Link>
                    {coach.level === "warn" && <span className="ml-2 text-[12px] text-smoke">or continue anyway</span>}
                  </div>
                )}
        
                <div className="mt-3 flex justify-end">
                  <button type="button" onClick={() => go(1)} className="h-8 rounded-full px-4 text-[13px] font-medium bg-bone text-kohl hover:opacity-90">Next</button>
                </div>
              </>
            ) : (
              <>
                <div onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void drop(e.dataTransfer.files); }}
                  className="flex flex-wrap items-center gap-2 rounded-[12px] border border-dashed border-line bg-ink px-3 py-2.5">
                  {state.drops.map((d) => (
                    <span key={d.assetId} className="flex items-center gap-1.5 rounded-full bg-ink-2 py-1 pl-2.5 pr-1.5 text-[12px] text-bone">
                      {d.kind === "video" ? <Video size={13} aria-hidden /> : <Mic size={13} aria-hidden />}{d.name}{d.durationSec ? ` · ${Math.round(d.durationSec)} s` : ""}
                      <button aria-label={`Remove ${d.name}`} onClick={() => onState({ ...state, drops: state.drops.filter((x) => x.assetId !== d.assetId), ...(d.kind === "video" ? { videoUse: undefined } : {}) })} className="rounded-full p-0.5 text-smoke hover:text-bone"><X size={12} /></button>
                    </span>
                  ))}
                  <button type="button" disabled={busy} onClick={() => file.current?.click()} className="flex items-center gap-1.5 text-[13px] text-smoke hover:text-bone"><Upload size={14} aria-hidden />{busy ? "Uploading…" : "Drop or choose files"}</button>
                  <input ref={file} type="file" multiple accept="video/mp4,video/quicktime,audio/mpeg,audio/wav,audio/x-wav,audio/mp4,audio/x-m4a,audio/aac" className="sr-only" tabIndex={-1} onChange={(e) => void drop(e.target.files)} />
                </div>
                {"ask" in pending && (
                  <div role="group" aria-label={pending.ask.question} className="mt-2 flex flex-wrap items-center gap-2 text-[13px]">
                    <span className="text-bone">{pending.ask.question}</span>
                    {pending.ask.options.map((o) => (
                      <button key={o.id} type="button" onClick={() => onState({ ...state, videoUse: o.id as VideoUseChoice })} className="h-7 rounded-full bg-ink-2 px-3 text-bone hover:bg-ink-3">{o.label}</button>
                    ))}
                  </div>
                )}
        
                <div className="mt-3 flex items-center justify-between gap-3">
                  <button type="button" onClick={() => go(0)} className="h-8 rounded-full px-4 text-[13px] font-medium border border-line text-bone hover:bg-ink">Back</button>
                  <span className="text-[13px] text-smoke">A video of you, voice recordings, or nothing. Then write what happens below.</span>
                </div>
              </>
            )}
          </motion.section>
        </AnimatePresence>
      </div>
    </div>
  );
}

export type { FilmInputs };
