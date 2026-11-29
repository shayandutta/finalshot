"use client";
/**
 * WORKFLOWS_PLAN §4i (Phase 6e): the "Room to anywhere" flow, in the picker's own row (nothing underneath it). Picking the
 * preset slides the row left to step 1, "Who's in it?"; choosing yourself slides on to step 2, "What do you have?"; the
 * composer's box is step 3, "What happens?". Every option is a square, rounded tile with an orange border, the height of
 * the preset cards. A Back tile slides back. Motion answers the click (the row slides); reduced motion: it jumps.
 * The input mode (M1-M5) is worked out from what was dropped; one follow-up question at most, as tiles. No jargon.
 */
import { ArrowLeft, Check, Clapperboard, Mic, PenLine, Plus, Video, X } from "lucide-react";
import Link from "next/link";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { inputsFromDrops, needsFromShots, photoCoach, type CoachPhoto, type Dropped, type FilmInputs, type VideoUseChoice } from "@frameloop/shared";
import { api, ApiError, type LibraryItemView } from "@/lib/api";
import { AddDialog } from "@/components/library/AddDialog";
import { useTrimPicker } from "./TrimPicker";

export interface RoomState { actorId?: string; drops: (Dropped & { name: string })[]; videoUse?: VideoUseChoice; nothing?: boolean }

/** The FilmInputs for the session, or the one question still open (the composer shows it instead of sending). */
export function roomInputs(state: RoomState, library: LibraryItemView[], text: string): ReturnType<typeof inputsFromDrops> {
  const actor = library.find((i) => i.id === state.actorId);
  const photos = actor ? [actor.assetId, ...(actor.photos ?? []).map((p) => p.assetId)] : [];
  return inputsFromDrops({ drops: state.drops, text, photos, ...(state.videoUse ? { videoUse: state.videoUse } : {}), transition: true });
}

/** A square option tile: rounded, orange border; filled softly when picked. */
function Tile({ on, onClick, children, label, dashed, as = "button", href }: { on?: boolean; onClick?: () => void; children: ReactNode; label: string; dashed?: boolean; as?: "button" | "link"; href?: string }) {
  const cls = `relative flex aspect-square h-full shrink-0 flex-col items-center justify-center gap-2 rounded-[14px] border-2 p-2 text-center text-[13px] font-medium leading-tight transition-colors ${dashed ? "border-dashed" : ""} ${on ? "border-[#FF8A1F] bg-[#FF8A1F]/12 text-bone" : "border-[#FF8A1F]/70 bg-white text-bone hover:bg-[#FF8A1F]/8"}`;
  if (as === "link" && href) return <Link href={href} aria-label={label} className={cls}>{children}</Link>;
  return <button type="button" aria-pressed={on} aria-label={label} onClick={onClick} className={cls}>{children}{on && <Check size={14} aria-hidden className="absolute right-2 top-2 text-[#C2410C]" />}</button>;
}

export function RoomCarousel({ library, state, onState, text, onLibraryChanged }: { library: LibraryItemView[]; state: RoomState; onState: (s: RoomState) => void; text: string; onLibraryChanged?: () => void }) {
  const reduced = useReducedMotion();
  // "Add yourself" opens the Library's add-actor dialog here (consent asked there), so the typed text and settings stay
  const [adding, setAdding] = useState(false);
  // 0 = the presets, 1 = Who's in it?, 2 = What do you have? (picking Room to anywhere lands on step 1)
  const [page, setPage] = useState(1);
  const actors = library.filter((i) => i.kind === "actor");
  const actor = actors.find((a) => a.id === state.actorId);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  // Round 2c E: a too-long video / recording opens the in / out picker instead of failing
  const trimPicker = useTrimPicker();
  // GAPS_1126 #9: "Nothing, I'll write it" = an AI voice speaks the script's lines; without ElevenLabs here, say why
  const [aiVoiceOff, setAiVoiceOff] = useState<string | null>(null);
  useEffect(() => { let live = true; api.voiceOptions().then((v) => { if (live) setAiVoiceOff(v.aiVoice.available ? null : v.aiVoice.reason ?? "not available"); }, () => undefined); return () => { live = false; }; }, []);
  const coachPhotos: CoachPhoto[] = actor ? [{ angle: "front", expression: "neutral" }, ...(actor.photos ?? []).map((p) => ({ angle: p.angle as CoachPhoto["angle"], expression: p.expression as CoachPhoto["expression"] }))] : [];
  const talks = state.drops.length > 0 || /\b(?:says?|talks?|tells?|speaks?|recording|vlog)\b/i.test(text);
  const coach = actor ? photoCoach(coachPhotos, needsFromShots([{ facing: "three_quarter", size: "close", talking: talks }, { facing: "left", size: "medium" }])) : null;
  const pending = roomInputs(state, library, text);
  const accept = useRef("video/mp4,video/quicktime");
  const pick = (kinds: string) => { accept.current = kinds; requestAnimationFrame(() => file.current?.click()); };
  const drop = async (files: FileList | null) => {
    setBusy(true);
    const added: RoomState["drops"] = [];
    try {
      for (const f of Array.from(files ?? [])) {
        const kind = f.type.startsWith("audio/") ? "audio" : f.type.startsWith("video/") ? "video" : null;
        if (!kind) { toast.error("Choose a video (MP4, MOV, WebM...) or a voice recording (MP3, WAV, M4A, OGG...)"); continue; }
        const a = await api.uploadReference(f, trimPicker.ask);
        added.push({ assetId: a.id, kind, name: f.name, ...(a.durationSec ? { durationSec: a.durationSec } : {}) });
      }
    } catch (e) { if (!(e instanceof ApiError && e.status === 0)) toast.error((e as Error).message); } finally {
      if (added.length) onState({ ...state, nothing: false, drops: [...state.drops, ...added] });
      setBusy(false); if (file.current) file.current.value = "";
    }
  };
  const titles = ["", "Who's in it?", "What do you have?"];
  // the step's tiles pop in one by one, to the right of the presets (motion answering the pick; reduced: they appear)
  const pop = (i: number) => ({ initial: reduced ? false : { opacity: 0, x: 18, scale: 0.94 }, animate: { opacity: 1, x: 0, scale: 1 }, exit: reduced ? { opacity: 0 } : { opacity: 0, x: -12, scale: 0.96 }, transition: { duration: 0.32, ease: [0.16, 1, 0.3, 1] as const, delay: reduced ? 0 : i * 0.07 } });
  const tiles: { key: string; node: ReactNode }[] = page === 1 ? [
    ...actors.map((a) => ({ key: "a" + a.id, node: (
      <Tile label={a.name} on={a.id === state.actorId} onClick={() => { onState({ ...state, actorId: a.id }); setPage(2); }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {a.imageUrl ? <img src={a.imageUrl} alt="" className="h-12 w-12 rounded-full object-cover" /> : <span className="h-12 w-12 rounded-full bg-ink-2" />}
        <span className="line-clamp-1">{a.name}</span>
      </Tile>) })),
    { key: "add", node: <Tile label="Add yourself" dashed onClick={() => setAdding(true)}><Plus size={18} aria-hidden /><span>Add yourself</span></Tile> },
    ...(coach && coach.level !== "ok" ? [{ key: "coach", node: (
      // more photos of an existing actor: the Library in a new tab (the composer keeps its text; its list reloads on focus)
      <Link href="/assets" target="_blank" rel="noopener" className="flex aspect-square h-full shrink-0 flex-col justify-center rounded-[14px] border-2 border-[#FF8A1F]/70 bg-white p-2.5 text-left text-[12px] leading-snug hover:bg-[#FF8A1F]/8">
        <span className="font-medium text-bone">{coach.message}</span>
        <span className="mt-1 font-medium text-[#C2410C]">Add photos</span>
      </Link>) }] : []),
  ] : [
    { key: "back", node: <Tile label="Back" onClick={() => setPage(1)}><ArrowLeft size={18} aria-hidden /><span>Back</span></Tile> },
    { key: "video", node: <Tile label="A video of me" on={state.drops.some((d) => d.kind === "video")} onClick={() => pick("video/mp4,video/quicktime,video/webm,video/x-matroska,video/x-msvideo")}><Video size={20} aria-hidden /><span>A video of me</span></Tile> },
    { key: "voice", node: <Tile label="My voice" on={state.drops.some((d) => d.kind === "audio")} onClick={() => pick("audio/mpeg,audio/wav,audio/x-wav,audio/mp4,audio/x-m4a,audio/aac,audio/ogg,audio/webm,audio/opus,audio/flac")}><Mic size={20} aria-hidden /><span>My voice</span></Tile> },
    { key: "nothing", node: <Tile label="Nothing, I'll write it" on={!!state.nothing && !state.drops.length} onClick={() => onState({ ...state, nothing: true, drops: [], videoUse: undefined })}><PenLine size={20} aria-hidden /><span>Nothing, I&apos;ll write it</span>{aiVoiceOff && <span className="text-[11px] leading-tight text-smoke" title={`AI voice ${aiVoiceOff}`}>No AI voice here ({aiVoiceOff}): lines stay silent</span>}</Tile> },
    ...("ask" in pending ? pending.ask.options.map((o) => ({ key: "ask" + o.id, node: <Tile label={o.label} on={state.videoUse === o.id} onClick={() => onState({ ...state, videoUse: o.id as VideoUseChoice })}><Clapperboard size={18} aria-hidden /><span>{o.label}</span></Tile> })) : []),
    ...state.drops.map((d) => ({ key: "d" + d.assetId, node: (
      <div className="relative flex aspect-square h-full shrink-0 flex-col items-center justify-center gap-1.5 rounded-[14px] border-2 border-[#FF8A1F] bg-[#FF8A1F]/12 p-2 text-center text-[12px] text-bone">
        {d.kind === "video" ? <Video size={18} aria-hidden /> : <Mic size={18} aria-hidden />}
        <span className="line-clamp-2 break-all">{d.name}</span>
        {d.durationSec ? <span className="text-smoke">{Math.round(d.durationSec)} s</span> : null}
        <button aria-label={`Remove ${d.name}`} onClick={() => onState({ ...state, drops: state.drops.filter((x) => x.assetId !== d.assetId), ...(d.kind === "video" ? { videoUse: undefined } : {}) })} className="absolute right-1.5 top-1.5 rounded-full p-0.5 text-smoke hover:text-bone"><X size={13} /></button>
      </div>) })),
    ...(busy ? [{ key: "busy", node: <div className="flex aspect-square h-full shrink-0 items-center justify-center rounded-[14px] border-2 border-dashed border-[#FF8A1F]/70 text-[13px] text-smoke">Uploading…</div> }] : []),
  ];
  return (
    // the presets keep their size in the column; the step's tiles sit outside it, to the right of the last preset, at the
    // same height (narrower screens: in a row under the presets)
    <>
      <div className="relative mt-6 flex h-[120px] items-stretch gap-3 px-[7px] xl:absolute xl:left-full xl:top-0 xl:mt-0 xl:h-full xl:px-0">
          <p aria-live="polite" className="absolute -top-5 left-0 whitespace-nowrap text-[13px] text-smoke">Step {page} of 3: {titles[page]}{"ask" in pending && page === 2 ? ` ${pending.ask.question}` : ""}</p>
          <AnimatePresence mode="popLayout" initial={true}>
            {tiles.map((x, i) => <motion.div key={x.key + page} className="h-full" {...pop(i)}>{x.node}</motion.div>)}
          </AnimatePresence>
      </div>
      <input ref={file} type="file" multiple accept={accept.current} className="sr-only" tabIndex={-1} onChange={(e) => void drop(e.target.files)} />
      {trimPicker.picker}
      {/* a portal: the composer's transformed / blurred ancestors would otherwise clip the fixed overlay */}
      {adding && createPortal(<AddDialog kind="actor" onClose={() => setAdding(false)} onSaved={(item) => { setAdding(false); onLibraryChanged?.(); onState({ ...state, actorId: item.id }); setPage(2); }} />, document.body)}
    </>
  );
}

export type { FilmInputs };
