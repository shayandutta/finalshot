"use client";
import { ArrowRight, ArrowUp, ChevronDown, Clapperboard, Crop, FileText, Paperclip, Plus, Sparkles, Timer, X } from "lucide-react";
import { applyPreflightPatch, ASPECT_IDS, CONVERT_UPLOAD, DURATIONS, FILM_FPS_OPTIONS, getStyleBible, getWorkflow, isWorkflowId, listStyleBibles, patchInputs, preflight, type PreflightOption, type PreflightQuestion, type StyleBibleId, listWorkflows, parseMentions, suggestWorkflow, VIDEO_CHOICES, type WorkflowId } from "@frameloop/shared";
import type { LibraryItemView, RefVideoAnalysisView } from "@/lib/api";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { QuestionCard } from "./QuestionCard";
import { useTrimPicker } from "./TrimPicker";
import { ViewfinderPicker } from "./ViewfinderPicker";
import { RoomCarousel, roomInputs, type FilmInputs, type RoomState } from "./RoomSteps";

/** Drag-and-drop and paste accept the same files as the Upload button: images, and one reference video. */
// Round 2c E: other common types (webm, gif, ...) are converted on the server instead of refused
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", ...Object.keys(CONVERT_UPLOAD).filter((t) => t.startsWith("image/"))];
const VIDEO_TYPES = ["video/mp4", "video/quicktime", ...Object.keys(CONVERT_UPLOAD).filter((t) => t.startsWith("video/"))];
const onlyImages = (list: FileList | null): File[] => {
  const all = Array.from(list ?? []);
  const ok = all.filter((f) => IMAGE_TYPES.includes(f.type) || VIDEO_TYPES.includes(f.type));
  if (all.length > ok.length) toast.error("Attach images (PNG, JPG, WebP, GIF...) or a video (MP4, MOV, WebM...)");
  return ok;
};
type VideoRole = "structure" | "style" | "motion" | "world_a";
const ROLE_NOTE: Record<VideoRole, string> = {
  structure: "Copies its shot count, shot sizes, lengths, pacing and camera moves onto your idea",
  style: "Copies its look: palette, light and lens feel",
  motion: "Copies the camera move of each shot",
  world_a: "Your real clip of your room: it opens the film, and your voice keeps going after the switch",
};
const ROLE_LABEL: Record<VideoRole, string> = { structure: "structure", style: "style", motion: "motion", world_a: "my room clip" };

/** The planner styles the composer offers (Part B calm wide, Part 8 social). */
export type PlanStyleChoice = "default" | "calm_wide" | "social" | "ad" | "transition" | "action";
export type AdLookChoice = "ugc-phone" | "brand-overcast" | "brand-teal-orange" | "brand-practical-dusk";

export interface ComposerHandle { focus: () => void; fill: (text: string) => void; attach: () => void }

/** Gap #13: what the less common frames are for (tooltips). */
const ASPECT_TITLE: Record<string, string> = { "4:3": "Classic TV / boutique ad frame", "2.39:1": "Cinema scope: rendered wide, then cropped top and bottom" };
const FPS_TITLE: Record<number, string> = { 24: "Film (default)", 25: "PAL broadcast", 30: "Social / web video" };

/** The ad looks with their picker names (E3; the preset says which of them it offers). */
const AD_LOOK_OPTIONS: { value: AdLookChoice; label: string; title: string }[] = [
  { value: "ugc-phone", label: "Phone (UGC)", title: "Real phone footage: handheld, natural light, real skin" },
  { value: "brand-overcast", label: "Brand · soft daylight", title: "Cinematic, flat overcast daylight" },
  { value: "brand-teal-orange", label: "Brand · teal & orange", title: "Cinematic blockbuster grade" },
  { value: "brand-practical-dusk", label: "Brand · dusk", title: "Cinematic low-key dusk, practical lamps" },
];

/**
 * WORKFLOWS_PLAN §5 / Phase 3: "What are you making?" One light card per preset: its name and a 3-5 word line (the
 * longer description is the tooltip). All presets in one row, no scrolling; the price comes on the plan card.
 */
function WorkflowPicker({ value, onChange }: { value: WorkflowId; onChange: (id: WorkflowId) => void }) {
  const presets = listWorkflows();
  return (
    <div role="radiogroup" aria-label="What are you making?" className="mb-3">
      <p className="mb-2 px-1 text-[13px] text-smoke">What are you making?</p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {presets.map((p) => {
          const on = p.id === value;
          return (
            <button key={p.id} type="button" role="radio" aria-checked={on} onClick={() => onChange(p.id)} title={p.blurb}
              className={`rounded-[14px] border px-3.5 py-2.5 text-left transition-[transform,background,border-color] hover:-translate-y-px ${on ? "border-saffron bg-ink-2 ring-1 ring-saffron/30" : "border-line bg-ink hover:border-line-strong hover:bg-ink-2"}`}>
              <span className="block truncate text-[14px] font-semibold leading-tight text-bone">{p.label}</span>
              <span className="mt-0.5 block truncate text-[12px] text-smoke">{p.tagline}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** A select that looks like a pill (native select underneath: keyboard + screen readers just work). */
function Pill({ icon, label, value, options, disabled, onChange }: {
  icon: React.ReactNode; label: string; value: string; options: { value: string; label: string; title?: string; off?: string }[]; disabled?: boolean; onChange: (v: string) => void;
}) {
  return (
    <label title={options.find((o) => o.value === value)?.title} className={`relative inline-flex h-9 items-center gap-1.5 rounded-full border border-line bg-ink-2 pl-3 pr-8 text-[13px] text-bone/85 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-saffron ${disabled ? "opacity-60" : "hover:border-line-strong hover:bg-ink-3"}`}>
      {icon}
      <span aria-hidden>{options.find((o) => o.value === value)?.label ?? value}</span>
      <ChevronDown size={13} className="pointer-events-none absolute right-2.5 text-smoke" aria-hidden />
      <select aria-label={label} disabled={disabled} value={value} onChange={(e) => onChange(e.target.value)} className="absolute inset-0 cursor-pointer opacity-0 disabled:cursor-default">
        {options.map((o) => <option key={o.value} value={o.value} title={o.title} disabled={!!o.off}>{o.off ? `${o.label} · ${o.off}` : o.title ? `${o.label} · ${o.title}` : o.label}</option>)}
      </select>
    </label>
  );
}

/**
 * Composer. `hero` = the big start-screen box ("Plan my video"); otherwise the thread box
 * ("Type your message..." + round send). "+" opens the attach menu (upload a reference image).
 */
export const Composer = forwardRef<ComposerHandle, {
  hero: boolean; disabled: boolean; aspect: string; duration: number; videoModel: string; lockSettings?: boolean;
  /** gap 3: why a video model cannot run here (id -> e.g. "needs FAL_KEY"); those options are disabled */
  videoModelOff?: Record<string, string>;
  inputKind?: "idea" | "script"; onInputKind?: (k: "idea" | "script") => void;
  planStyle?: PlanStyleChoice; onPlanStyle?: (s: PlanStyleChoice) => void;
  workflow?: WorkflowId; onWorkflow?: (w: WorkflowId) => void;
  adLook?: AdLookChoice; onAdLook?: (l: AdLookChoice) => void;
  fps?: 24 | 25 | 30; onFps?: (f: 24 | 25 | 30) => void;
  styleBible?: StyleBibleId | null; onStyleBible?: (s: StyleBibleId | null) => void;
  concepts?: boolean; onConcepts?: (on: boolean) => void;
  onAspect: (a: string) => void; onDuration: (d: number) => void; onVideoModel: (m: string) => void;
  onSend: (text: string, attachmentIds: string[], fictional: boolean, referenceVideo?: { assetId: string; role: VideoRole }, inputs?: FilmInputs, answers?: { acks?: string[]; scriptFit?: "tighten" | "best_parts" }) => Promise<void>;
}>(function Composer({ hero, disabled, aspect, duration, videoModel, videoModelOff, lockSettings, inputKind = "idea", onInputKind, planStyle = "default", onPlanStyle, workflow = "cinematic", onWorkflow, adLook = "ugc-phone", onAdLook, fps = 24, onFps, styleBible = null, onStyleBible, concepts = false, onConcepts, onAspect, onDuration, onVideoModel, onSend }, ref) {
  const [text, setText] = useState("");
  // Round 2c D: a face photo's consent is asked inline ("Before we start"), not in a modal
  const [files, setFiles] = useState<{ id: string; url: string; hasFace?: boolean; consent?: boolean }[]>([]);
  const trimPicker = useTrimPicker();
  // A2.5: one reference video, its role, and its analysis (the shot strip under the composer)
  const [video, setVideo] = useState<{ id: string; role: VideoRole; view: RefVideoAnalysisView | null } | null>(null);
  useEffect(() => {
    if (!video || video.view?.status === "ready" || video.view?.status === "failed") return;
    const t = setTimeout(() => { void api.referenceAnalysis(video.id).then((view) => setVideo((v) => (v && v.id === video.id ? { ...v, view } : v))).catch(() => undefined); }, 2000);
    return () => clearTimeout(t);
  }, [video]);
  const [sending, setSending] = useState(false);
  // Phase 3: a preset suggested from the words (never switched silently: the user clicks); dismissed = not again for this preset
  const [dismissed, setDismissed] = useState<WorkflowId | null>(null);
  const suggestion = hero && onWorkflow ? suggestWorkflow(text, listWorkflows().map((p) => p.id)) : undefined;
  const showSuggestion = suggestion && suggestion.id !== workflow && suggestion.id !== dismissed;
  const preset = getWorkflow(workflow);
  // WORKFLOWS_PLAN §4i (Phase 6e): Room to anywhere = three plain steps; everything else lives behind "More options"
  const roomFlow = hero && !!onWorkflow && workflow === "transition";
  const [room, setRoom] = useState<RoomState>({ drops: [] });
  const [more, setMore] = useState(false);
  // every preset: the options live behind More options, so the box keeps one size (Shayan 2026-11-25)
  const showPills = !hero || more;
  const [menu, setMenu] = useState(false);
  // E1: @mentions from the user's library (the list pops up while typing "@..."); reloaded after an actor is added in
  // place, and when the tab comes back into focus (the Library opened in another tab)
  const [library, setLibrary] = useState<LibraryItemView[]>([]);
  const reloadLibrary = useCallback(() => { api.library().then(setLibrary).catch(() => undefined); }, []);
  useEffect(() => {
    reloadLibrary();
    window.addEventListener("focus", reloadLibrary);
    return () => window.removeEventListener("focus", reloadLibrary);
  }, [reloadLibrary]);
  const [mention, setMention] = useState<{ query: string; start: number; index: number } | null>(null);
  const matches = mention ? library.filter((i) => i.handle.startsWith(mention.query) || i.name.toLowerCase().includes(mention.query)).slice(0, 6) : [];
  const mentioned = parseMentions(text).map((h) => library.find((i) => i.handle === h)).filter((i): i is LibraryItemView => !!i);
  const findMention = (el: HTMLTextAreaElement) => {
    const before = el.value.slice(0, el.selectionStart ?? el.value.length);
    const m = before.match(/(^|[^a-z0-9_.@])@([a-z0-9_-]{0,32})$/i);
    setMention(m ? { query: m[2]!.toLowerCase(), start: before.length - m[2]!.length - 1, index: 0 } : null);
  };
  const pick = (item: LibraryItemView) => {
    if (!mention || !area.current) return;
    const el = area.current;
    const end = el.selectionStart ?? text.length;
    const next = `${text.slice(0, mention.start)}@${item.handle} ${text.slice(end)}`;
    setText(next);
    setMention(null);
    requestAnimationFrame(() => { const pos = mention.start + item.handle.length + 2; el.focus(); el.setSelectionRange(pos, pos); grow(el); });
  };
  const area = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const grow = (el: HTMLTextAreaElement) => { el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 8 * 26)}px`; };
  useImperativeHandle(ref, () => ({
    focus: () => area.current?.focus(),
    fill: (t) => { setText(t); requestAnimationFrame(() => { if (area.current) { grow(area.current); area.current.focus(); } }); },
    attach: () => fileInput.current?.click(),
  }));
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [menu]);
  const canSend = text.trim().length >= 3 && !disabled && !sending && video?.view?.status !== "analyzing" && !(video && !video.view);

  // Round 2c: "Before we start", the code-only check (0 tokens), live as the user types / attaches and again on Send.
  // Answers patch what the user gave; accepted questions (acks) are never asked again; the server runs the same check.
  const [acks, setAcks] = useState<string[]>([]);
  const [scriptFit, setScriptFit] = useState<"tighten" | "best_parts" | undefined>(undefined);
  const [inputsPatch, setInputsPatch] = useState<Record<string, unknown>>({});
  const [aiVoiceOff, setAiVoiceOff] = useState<string | null>(null);
  useEffect(() => { if (hero) api.voiceOptions().then((v) => setAiVoiceOff(v.aiVoice.available ? null : v.aiVoice.reason ?? "not available"), () => undefined); }, [hero]);
  const [settled, setSettled] = useState("");
  useEffect(() => { const t = setTimeout(() => setSettled(text), 600); return () => clearTimeout(t); }, [text]);
  const inputsFor = (body: string): FilmInputs | undefined => {
    if (!roomFlow) return undefined;
    const r = roomInputs(room, library, body);
    return "ask" in r ? undefined : patchInputs(r.inputs, inputsPatch);
  };
  const check = (body: string): PreflightQuestion[] => preflight({
    text: body, aspect, durationSec: duration, acks, scriptFit,
    ...(hero ? { inputKind, workflow, style: planStyle, inputs: inputsFor(body), videoModel, videoModelOff, aiVoiceOff } : {}),
    attachments: files.map((f) => ({ id: f.id, hasFace: f.hasFace, consent: f.consent })),
    library: library.map((i) => ({ handle: i.handle, kind: i.kind, name: i.name, labelText: i.labelText })),
  });
  // while the user is mid-word on an @handle the mention questions wait
  const questions = (settled.trim().length >= 3 || files.length > 0 ? check(settled) : []).filter((q) => !(mention && q.id.startsWith("mention:")));
  const answer = async (_q: PreflightQuestion, o: PreflightOption) => {
    const p = o.patch;
    if (p.durationSec !== undefined) onDuration(p.durationSec);
    if (p.aspect) onAspect(p.aspect);
    if (p.videoModel) onVideoModel(p.videoModel);
    if (p.workflow && onWorkflow && isWorkflowId(p.workflow)) onWorkflow(p.workflow);
    if (p.textReplace || p.textAppend) { const next = applyPreflightPatch({ text, aspect, durationSec: duration }, p).text; setText(next); setSettled(next); }
    if (p.inputs) setInputsPatch((x) => ({ ...x, ...p.inputs }));
    if (p.ack) setAcks((x) => [...new Set([...x, p.ack!])]);
    if (p.scriptFit) setScriptFit(p.scriptFit);
    if (p.client === "attach") fileInput.current?.click();
    if (p.client === "focus") area.current?.focus();
    if (p.client === "library") window.open("/assets", "_blank", "noopener");
    try {
      if (p.consent?.length) { for (const id of p.consent) await api.consentAsset(id); setFiles((x) => x.map((f) => (p.consent!.includes(f.id) ? { ...f, consent: true } : f))); }
      if (p.removeAttachment) { const id = p.removeAttachment; setFiles((x) => x.filter((f) => f.id !== id)); await api.deleteAsset(id); }
    } catch (e) { toast.error((e as Error).message); }
  };

  const send = async () => {
    if (!canSend) return;
    // the same check on Send, on the exact text: anything open is asked first (nothing is sent, nothing is spent)
    if (check(text.trim()).length) { setSettled(text); toast.message("Before we start: one thing to check above"); return; }
    // the Room flow: the inputs (M1-M5) come from what was dropped; one open question = ask it, don't send yet
    let inputs: FilmInputs | undefined;
    let body = text.trim();
    if (roomFlow) {
      const r = roomInputs(room, library, body);
      if ("ask" in r) { toast.message(r.ask.question); return; }
      inputs = patchInputs(r.inputs, inputsPatch);
      const actor = library.find((i) => i.id === room.actorId);
      if (actor && !body.includes(`@${actor.handle}`)) body = `@${actor.handle} ${body}`;
    }
    setSending(true);
    try {
      await onSend(body, files.map((f) => f.id), true, video && video.view?.status === "ready" ? { assetId: video.id, role: video.role } : undefined, inputs, { ...(acks.length ? { acks } : {}), ...(scriptFit ? { scriptFit } : {}) });
      setRoom({ drops: [] });
      setText(""); setSettled(""); setFiles([]); setVideo(null); setAcks([]); setScriptFit(undefined); setInputsPatch({});
      if (area.current) area.current.style.height = "auto";
    } finally { setSending(false); }
  };
  const [dragging, setDragging] = useState(false);
  const attach = async (list: FileList | File[] | null) => {
    for (const f of Array.from(list ?? [])) {
      try {
        if (VIDEO_TYPES.includes(f.type)) {
          if (!hero) { toast.error("A reference video goes with a new film"); continue; }
          toast.message("Uploading the reference video…");
          const v = await api.uploadReference(f, trimPicker.ask);
          setVideo({ id: v.id, role: workflow === "transition" ? "world_a" : "structure", view: null });
          continue;
        }
        const a = await api.uploadReference(f);
        setFiles((x) => [...x, { id: a.id, url: a.url, hasFace: a.hasFace, consent: !a.hasFace }]);
        // the photo's aspect ratio becomes the film's (ROADMAP A2.4); the user can still change it
        if (hero && !lockSettings) {
          const bmp = await createImageBitmap(f).catch(() => null);
          if (bmp) {
            const r = bmp.width / bmp.height;
            onAspect(r < 0.8 ? "9:16" : r > 2.1 ? "2.39:1" : r > 1.55 ? "16:9" : r > 1.2 ? "4:3" : "1:1");
            bmp.close();
          }
        }
        // Round 2c D: a face photo -> the consent question, inline above the box (one tap, then go)
      } catch (e) { if (!(e instanceof ApiError && e.status === 0)) toast.error((e as Error).message); }
    }
  };

  return (
    <div className="relative">
      {trimPicker.picker}
      {menu && (
        <div role="menu" className="absolute bottom-full left-0 z-20 mb-3 w-[420px] max-w-full rounded-2xl border border-line-strong bg-ink-2 p-2 shadow-2xl" onClick={(e) => e.stopPropagation()}>
          <button role="menuitem" onClick={() => { setMenu(false); fileInput.current?.click(); }} className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left hover:bg-ink-3">
            <Paperclip size={18} className="text-bone/80" aria-hidden />
            <span className="text-[16px] text-bone">Upload</span><span className="text-[15px] text-smoke">A reference image or video (up to 2 min; a longer one, you pick the part)</span>
          </button>
        </div>
      )}
      {/* the preset picker: ViewfinderPicker (stills + viewfinder brackets); FilmStrip is the film-strip alternative */}
      {hero && onWorkflow && (
        // one structure for every preset (the picker never remounts, so nothing jumps); Room to anywhere adds its step
        // tiles beside the presets (RoomCarousel), nothing underneath
        <div className="relative mb-5">
          <ViewfinderPicker className="" presets={listWorkflows()} value={workflow} onChange={onWorkflow} />
          {roomFlow && <RoomCarousel library={library} state={room} onState={setRoom} text={text} onLibraryChanged={reloadLibrary} />}
        </div>
      )}
      {showSuggestion && onWorkflow && (
        <div role="status" className="mb-2 flex flex-wrap items-center gap-2 rounded-[12px] border border-line bg-ink-2 px-3 py-2 text-[13px] text-bone/85">
          <Sparkles size={14} className="text-saffron" aria-hidden />
          <span>Sounds like a <strong className="font-semibold">{getWorkflow(suggestion.id).label}</strong>: {suggestion.reason}.</span>
          <button type="button" onClick={() => onWorkflow(suggestion.id)} className="ml-auto h-7 rounded-full bg-bone px-3 text-[12px] font-medium text-kohl hover:opacity-90">Switch</button>
          <button type="button" aria-label="Keep my choice" onClick={() => setDismissed(suggestion.id)} className="rounded-full p-1 text-smoke hover:text-bone"><X size={13} /></button>
        </div>
      )}
      {questions.length > 0 && (
        <div className="mb-2"><QuestionCard compact questions={questions} onPick={answer} /></div>
      )}
      <div
        onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }}
        onDrop={(e) => { e.preventDefault(); setDragging(false); void attach(onlyImages(e.dataTransfer.files)); }}
        onPaste={(e) => { const imgs = onlyImages(e.clipboardData.files); if (imgs.length) { e.preventDefault(); void attach(imgs); } }}
        className={`border bg-white shadow-[0_1px_0_rgba(20,18,16,0.04),0_22px_48px_-30px_rgba(60,30,0,0.45)] transition-colors focus-within:border-[#141210]/40 ${dragging ? "border-line-strong bg-ink-2" : "border-line"} ${hero ? "rounded-[20px] px-3 pb-3 pt-4" : "rounded-[20px] px-3 pb-3 pt-3"}`}>
        {dragging && <p className="mb-2 px-2 text-[13px] text-bone/80">Drop the image or video to attach it</p>}
        {video && <VideoStrip video={video} roles={workflow === "transition" ? ["world_a", "structure", "style", "motion"] : ["structure", "style", "motion"]} onRole={(role) => setVideo((v) => (v ? { ...v, role } : v))} onRemove={() => { void api.deleteAsset(video.id).catch(() => undefined); setVideo(null); }} />}
        {files.length > 0 && (
          <div className="mb-3 flex gap-2">{files.map((f) => (
            <div key={f.id} className="relative">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={f.url} alt="reference" className="h-14 w-14 rounded-lg object-cover" />
              <button aria-label="Remove reference" onClick={() => setFiles((x) => x.filter((y) => y.id !== f.id))} className="absolute -right-1 -top-1 rounded-full bg-kohl p-0.5"><X size={12} /></button>
            </div>
          ))}</div>
        )}
        {mentioned.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5 px-1">{mentioned.map((i) => (
            <span key={i.id} className="flex items-center gap-1.5 rounded-full border border-line bg-ink-2 py-0.5 pl-0.5 pr-2.5 text-[13px] text-bone">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {i.imageUrl ? <img src={i.imageUrl} alt="" className="h-5 w-5 rounded-full object-cover" /> : <span className="h-5 w-5 rounded-full bg-ink-3" />}
              {i.name}<span className="text-smoke">· {i.kind === "location" ? "place" : i.kind === "style" ? "look" : i.kind}</span>
            </span>
          ))}</div>
        )}
        {mention && matches.length > 0 && (
          <div role="listbox" aria-label="Library" className="relative">
            <ul className="absolute bottom-1 left-0 z-20 w-full max-w-[360px] overflow-hidden rounded-xl border border-line bg-ink shadow-lg">{matches.map((i, n) => (
              <li key={i.id} role="option" aria-selected={n === mention.index}>
                <button type="button" onMouseDown={(e) => { e.preventDefault(); pick(i); }} className={`flex w-full items-center gap-2.5 px-3 py-2 text-left ${n === mention.index ? "bg-ink-3" : "hover:bg-ink-2"}`}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {i.imageUrl ? <img src={i.imageUrl} alt="" className="h-8 w-8 rounded-md object-cover" /> : <span className="h-8 w-8 rounded-md bg-ink-3" />}
                  <span className="min-w-0"><span className="block truncate text-[14px] text-bone">{i.name}</span><span className="block truncate text-[12px] text-smoke">@{i.handle} · {i.kind === "location" ? "place" : i.kind === "style" ? "look" : i.kind}</span></span>
                </button>
              </li>
            ))}</ul>
          </div>
        )}
        {mention && !matches.length && library.length === 0 && mention.query.length === 0 && (
          <p className="mb-1 px-2 text-[12px] text-smoke">Save actors and products in the Library to use them here as @name.</p>
        )}
        <textarea
          ref={area} rows={hero ? 2 : 1} value={text} aria-label={hero ? "Describe your idea" : "Message"}
          placeholder={roomFlow ? "3. What happens? (I'm in my room, I snap, and I'm in Tokyo at night)" : hero ? "Describe your idea or paste your script" : "Type your message..."}
          onChange={(e) => { setText(e.target.value); grow(e.target); findMention(e.target); }}
          onKeyDown={(e) => {
            if (mention && matches.length) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setMention({ ...mention, index: (mention.index + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length }); return; }
              if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(matches[mention.index] ?? matches[0]!); return; }
              if (e.key === "Escape") { e.preventDefault(); setMention(null); return; }
            }
            if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); }
          }}
          onBlur={() => setTimeout(() => setMention(null), 150)}
          className={`composer-input w-full resize-none bg-transparent px-2 text-[15px] leading-[22px] text-bone placeholder:text-smoke focus:outline-none ${hero ? "min-h-[54px]" : ""}`}
        />
        <div className="mt-2 flex items-start gap-2">
          <button type="button" aria-label="Attach" aria-haspopup="menu" aria-expanded={menu} onClick={(e) => { e.stopPropagation(); setMenu((m) => !m); }}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-line bg-ink-2 text-bone hover:bg-ink-3"><Plus size={17} /></button>
          <input ref={fileInput} type="file" accept={[...IMAGE_TYPES, ...VIDEO_TYPES].join(",")} className="sr-only" tabIndex={-1} onChange={(e) => void attach(e.target.files)} />
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            {hero && (
              <button type="button" aria-expanded={more} onClick={() => setMore((m) => !m)} className="inline-flex h-9 items-center rounded-full border border-line bg-ink-2 px-3 text-[13px] text-bone/85 hover:bg-ink-3">{more ? "Fewer options" : "More options"}</button>
            )}
            {showPills && hero && onInputKind && (
              // ViMax's two ways in: a short idea (we write the story and script) or your own full script
              <Pill icon={<FileText size={14} aria-hidden />} label="What you typed" value={inputKind} onChange={(v) => onInputKind(v as "idea" | "script")}
                options={[{ value: "idea", label: "Idea", title: "We write the story and the script" }, { value: "script", label: "Script", title: "Your full script, scene by scene" }]} />
            )}
            {showPills && hero && onPlanStyle && (!onWorkflow || (preset.planStyles?.length ?? 0) > 0) && (
              // Part B pacing, now under the preset that offers it (the short film: Standard / Calm wide). Without the
              // preset picker (old callers) the full old list stays.
              <Pill icon={<Crop size={14} aria-hidden />} label="Style" value={planStyle} onChange={(v) => onPlanStyle(v as PlanStyleChoice)}
                options={onWorkflow
                  ? [{ value: "default", label: "Standard", title: "Coverage cut for the story" }, { value: "calm_wide", label: "Calm wide", title: "Fewer, longer wide shots, one close-up" }]
                  : [{ value: "default", label: "Standard", title: "Coverage cut for the story" }, { value: "calm_wide", label: "Calm wide", title: "Fewer, longer wide shots, one close-up" }, { value: "social", label: "Social", title: "Vertical 9:16, up to 35 s, a hook in the first 2 s, text on screen" }, { value: "ad", label: "Ad", title: "A brand ad: product in the first 3 s, ends on the packshot and your call to action. Mention your product with @" }]} />
            )}
            {showPills && hero && onAdLook && (onWorkflow ? preset.looks.length > 1 : planStyle === "ad") && (
              // E3: the ad looks Shayan's blind ratings backed (M1b, 2026-11-24); the preset says which it offers
              <Pill icon={<Sparkles size={14} aria-hidden />} label="Ad look" value={adLook} onChange={(v) => onAdLook(v as AdLookChoice)}
                options={AD_LOOK_OPTIONS.filter((o) => !onWorkflow || (preset.looks as string[]).includes(o.value))} />
            )}
            {showPills && hero && onConcepts && (
              // Part 1 Creative Director: 3 concepts first, you pick one (Idea: on by default; Script: an optional layer, off)
              <Pill icon={<Sparkles size={14} aria-hidden />} label="Concepts" value={concepts ? "on" : "off"} onChange={(v) => onConcepts(v === "on")}
                options={[{ value: "on", label: "Concepts", title: inputKind === "script" ? "3 concept layers for your script (your words stay as written); you pick one" : "3 concepts first, scored by a judge; you pick one" }, { value: "off", label: "No concepts", title: "Plan straight away" }]} />
            )}
            {showPills && <Pill icon={<Clapperboard size={14} aria-hidden />} label="Video model" value={videoModel} disabled={lockSettings} onChange={onVideoModel}
              options={VIDEO_CHOICES.map((c) => ({ value: c.id, label: c.label, title: c.note, ...(videoModelOff?.[c.id] ? { off: videoModelOff[c.id] } : {}) }))} />}
            {showPills && <Pill icon={<Crop size={14} aria-hidden />} label="Aspect ratio" value={aspect} disabled={lockSettings} onChange={onAspect}
              options={(hero && onWorkflow ? preset.aspects : ASPECT_IDS).map((a) => ({ value: a, label: a, ...(ASPECT_TITLE[a] ? { title: ASPECT_TITLE[a] } : {}) }))} />}
            {showPills && hero && onStyleBible && (
              // gap #7: a style bible (framing, palette, lenses, moves, acting); picking one suggests its frame
              <Pill icon={<Sparkles size={14} aria-hidden />} label="Film style" value={styleBible ?? "none"} onChange={(v) => {
                const id = v === "none" ? null : (v as StyleBibleId);
                onStyleBible(id);
                const want = id ? getStyleBible(id).defaultAspect : null;
                if (want && (!onWorkflow || (preset.aspects as string[]).includes(want))) onAspect(want);
              }}
                options={[{ value: "none", label: "No film style", title: "The planner picks the look" }, ...listStyleBibles().map((b) => ({ value: b.id, label: b.label, title: b.blurb }))]} />
            )}
            {showPills && hero && onFps && (
              // gap #13: output frame rate; the edit is cut at 24 and conformed to 25 / 30 after it
              <Pill icon={<Timer size={14} aria-hidden />} label="Frame rate" value={String(fps)} onChange={(v) => onFps(Number(v) as 24 | 25 | 30)}
                options={FILM_FPS_OPTIONS.map((f) => ({ value: String(f), label: `${f} fps`, title: FPS_TITLE[f] }))} />
            )}
            {showPills && <Pill icon={<Timer size={14} aria-hidden />} label="Duration" value={String(duration)} disabled={lockSettings} onChange={(v) => onDuration(Number(v))}
              options={(DURATIONS as readonly number[]).includes(duration) ? DURATIONS.map((d) => ({ value: String(d), label: `${d}s` })) : [...DURATIONS.map((d) => ({ value: String(d), label: `${d}s` })), { value: String(duration), label: `${duration}s` }]} />}
            {hero ? (
              <button onClick={() => void send()} disabled={!canSend}
                className={`inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-[14px] font-medium transition-colors ${canSend ? "btn-eye" : "bg-ink-2 text-smoke"}`}>
                Plan my video <ArrowRight size={15} aria-hidden />
              </button>
            ) : (
              <button onClick={() => void send()} disabled={!canSend} aria-label="Send"
                className={`grid h-9 w-9 place-items-center rounded-full ${canSend ? "bg-bone text-kohl hover:opacity-90" : "bg-ink-2 text-smoke"}`}><ArrowUp size={16} /></button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});

/** A2.5: the reference video's shots as thumbnails, so the user sees what will be copied. */
function VideoStrip({ video, roles, onRole, onRemove }: { video: { id: string; role: VideoRole; view: RefVideoAnalysisView | null }; roles: VideoRole[]; onRole: (r: VideoRole) => void; onRemove: () => void }) {
  const v = video.view;
  return (
    <div className="mb-3 rounded-[12px] border border-line bg-ink p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] text-bone/80">Reference video</span>
        {roles.map((r) => (
          <button key={r} title={ROLE_NOTE[r]} aria-pressed={video.role === r} onClick={() => onRole(r)}
            className={`h-7 rounded-full px-3 text-[12px] capitalize ${video.role === r ? "bg-bone text-kohl" : "bg-ink-2 text-bone/80 hover:bg-ink-3"}`}>{ROLE_LABEL[r]}</button>
        ))}
        <span className="text-[12px] text-smoke">{ROLE_NOTE[video.role]}</span>
        <button aria-label="Remove reference video" onClick={onRemove} className="ml-auto rounded-full p-1 text-smoke hover:text-bone"><X size={14} /></button>
      </div>
      {!v || v.status === "analyzing" ? <p className="mt-2 text-[12px] text-smoke">Finding its shots…</p>
        : v.status === "failed" ? <p className="mt-2 text-[12px] text-bad">{v.error ?? "Could not analyze this video"}</p>
        : (
          <div className="mt-2 flex gap-1.5 overflow-x-auto pb-1">
            {v.shots.map((s) => {
              const t = v.thumbs.find((x) => x.index === s.index);
              return (
                <figure key={s.index} className="w-[92px] shrink-0">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {t ? <img src={t.url} alt={`shot ${s.index + 1}`} className="h-[52px] w-[92px] rounded-[6px] object-cover" /> : <div className="h-[52px] w-[92px] rounded-[6px] bg-ink-2" />}
                  <figcaption className="mt-0.5 text-[11px] leading-tight text-smoke">{s.durationSec.toFixed(1)}s{s.size ? ` · ${s.size}` : ""}{s.cameraMove !== "static" ? ` · ${s.cameraMove.replace("_", " ")}` : ""}</figcaption>
                </figure>
              );
            })}
          </div>
        )}
    </div>
  );
}
