"use client";
import { ArrowDown, BookOpen, Film, Workflow } from "lucide-react";


import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AppShell } from "@/components/shell/AppShell";
import { TUTORIALS, TutorialsModal } from "@/components/shell/TutorialsModal";
import { connectLive, type EventSourceCtor } from "@frameloop/shared";
import { api, type HeroFilm, type Session } from "@/lib/api";
import { FLAGS } from "@/lib/flags";
import { AgentStepCard } from "./AgentStepCard";
import { ConceptCard } from "./ConceptCard";
import { Composer, type AdLookChoice, type ComposerHandle, type PlanStyleChoice } from "./Composer";
import { DEFAULT_DURATION, DEFAULT_VIDEO_MODEL, getWorkflow, VIDEO_CHOICES, type FilmInputs, type PreflightOption, type PreflightQuestion, type StyleBibleId, type VideoChoice, type WorkflowId } from "@frameloop/shared";
import { MovieCard } from "./MovieCard";
import { PlanCard } from "./PlanCard";
import { QuestionCard } from "./QuestionCard";
import { StoryboardCard } from "./StoryboardCard";
import { playVideo } from "@/lib/playVideo";

/** Slot sizes/offsets measured from the reference: a 410px centre film, two smaller ones each side, tucked behind. */
const SLOTS = [
  { offset: -2, w: 276, h: 155, x: -290 },
  { offset: -1, w: 352, h: 198, x: -152 },
  { offset: 0, w: 410, h: 236, x: 0 },
  { offset: 1, w: 352, h: 198, x: 152 },
  { offset: 2, w: 276, h: 155, x: 290 },
];

/**
 * Up to 5 films, the middle one larger and playing, the others stacked behind it (only real
 * films, never placeholders). Nothing moves on its own: clicking a side film slides the strip
 * so it comes to the centre (each card keeps its element, so it glides left or right).
 */
/** finalshot's own showcase films (the /launch picks), shown in the strip until the user has made one. */
const SHOWCASE: HeroFilm[] = [
  { title: "The Red Umbrella", url: "/launch/picks/U3.mp4", poster: "/launch/picks/U3.jpg", aspect: "16:9" },
  { title: "The Thaw", url: "/launch/picks/T4.mp4", poster: "/launch/picks/T4.jpg", aspect: "16:9" },
  { title: "Petals in spring", url: "/launch/picks/U5.mp4", poster: "/launch/picks/U5.jpg", aspect: "16:9" },
  { title: "Desert Sunset", url: "/launch/picks/DS2.mp4", poster: "/launch/picks/DS2.jpg", aspect: "16:9" },
  { title: "Under the aurora", url: "/launch/picks/R8.mp4", poster: "/launch/picks/R8.jpg", aspect: "16:9" },
];

function HeroStrip({ films }: { films: HeroFilm[] }) {
  // `at` is a virtual position that never wraps: card v shows films[v mod n]. Clicking a side
  // card moves `at` by its offset, so the cards that stay on screen keep their element and glide.
  const [at, setAt] = useState(0);
  const n = films.length;
  if (n === 0) return null;
  const cards = SLOTS.map((slot) => ({ slot, v: at + slot.offset }));
  return (
    // below 640px the strip is scaled down from its top centre and clipped at the sides
    <div className="relative mx-auto h-[176px] w-full max-w-[1010px] max-sm:overflow-hidden sm:h-[244px]" aria-label="Films made with finalshot">
      <div className="absolute inset-x-0 top-0 h-[244px] origin-top max-sm:scale-[0.72]">
        {cards.map(({ slot, v }) => {
          const film = films[((v % n) + n) % n]!;
          return <HeroCard key={v} film={film} slot={slot} center={slot.offset === 0} onPick={() => setAt(v)} />;
        })}
      </div>
    </div>
  );
}

function HeroCard({ film, slot, center, onPick }: { film: HeroFilm; slot: (typeof SLOTS)[number]; center: boolean; onPick: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (center) playVideo(v); else v.pause();
  }, [center]);
  return (
    <button type="button" onClick={center ? undefined : onPick} aria-label={center ? film.title : `Show ${film.title}`} tabIndex={center ? -1 : 0}
      className={`absolute top-1/2 overflow-hidden rounded-[14px] border border-line bg-ink p-0 shadow-[0_24px_50px_-24px_rgba(20,18,16,0.45)] transition-[left,width,height,filter] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${center ? "cursor-default" : "cursor-pointer brightness-75 hover:brightness-100"}`}
      style={{ width: slot.w, height: slot.h, left: `calc(50% + ${slot.x}px - ${slot.w / 2}px)`, transform: "translateY(-50%)", zIndex: 10 - Math.abs(slot.offset) }}>
      {/* no poster: show the frame 1.5 s in (films open on a fade from black, so the first frame is black) */}
      <video ref={video} src={film.poster ? film.url : `${film.url}#t=1.5`} poster={film.poster} muted loop playsInline preload={film.poster ? "metadata" : "auto"} className="pointer-events-none h-full w-full object-cover" />
    </button>
  );
}

/**
 * Quickstart (QUICKSTART_MASTERPLAN §2). Empty: real films, headline, the big composer.
 * Thread: user bubble -> Movie planning -> line -> Plan card -> "Generating your movie." -> Movie card.
 * ONE scroll container (this area, scrollbar hidden); the composer is pinned under it.
 */
export function QuickstartChat({ projectId }: { projectId?: string }) {
  const router = useRouter();
  const search = useSearchParams();
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(!!projectId);
  const [aspect, setAspect] = useState("16:9");
  const [duration, setDuration] = useState<number>(DEFAULT_DURATION);
  const [inputKind, setInputKind] = useState<"idea" | "script">("idea");
  const [planStyle, setPlanStyleState] = useState<PlanStyleChoice>("default");
  // Part 8: the social format is vertical and at most 35 s (the server enforces it too)
  const setPlanStyle = (v: PlanStyleChoice) => { setPlanStyleState(v); if (v === "social" || v === "ad") { setAspect("9:16"); setDuration((d) => Math.min(d, 30)); } };
  // E3 Ad mode: the ad's look (UGC phone by default; the aspect stays changeable for 1:1 / 16:9 placements)
  const [adLook, setAdLook] = useState<AdLookChoice>("ugc-phone");
  // gap #13: output frame rate (24 default)
  const [fps, setFps] = useState<24 | 25 | 30>(24);
  // gap #7: the style bible (none by default)
  const [styleBible, setStyleBible] = useState<StyleBibleId | null>(null);
  // WORKFLOWS_PLAN Phase 3: what the user is making. A pick sets the preset's defaults (plan style, look, an aspect it
  // offers, its length limit); the user can still change them below. The server applies the same rules (withFormat).
  const [workflow, setWorkflowState] = useState<WorkflowId>("cinematic");
  const pickWorkflow = (id: WorkflowId) => {
    const p = getWorkflow(id);
    setWorkflowState(id);
    setPlanStyleState(p.planStyle);
    if (p.looks[0]) setAdLook(p.looks[0] as AdLookChoice);
    setAspect((a) => ((p.aspects as string[]).includes(a) ? a : p.aspects[0]!));
    setDuration((d) => Math.min(d, p.maxSec));
  };
  // Part 1: concepts first in Idea mode; in Script mode an optional layer, off unless picked
  const [concepts, setConcepts] = useState(true);
  const pickInputKind = (k: "idea" | "script") => { setInputKind(k); setConcepts(k === "idea"); };
  // the video model pick is remembered on this device (default: Wan2.2 on Modal)
  const [videoModel, setVideoModelState] = useState<string>(DEFAULT_VIDEO_MODEL);
  useEffect(() => {
    try {
      const v = localStorage.getItem("fl:videoModel");
      if (v && VIDEO_CHOICES.some((c) => c.id === v)) setVideoModelState(v);
    } catch { /* storage blocked: keep the default */ }
  }, []);
  // gap 3: models this server cannot run (e.g. fal without FAL_KEY) are disabled with the reason; a remembered pick
  // that cannot run here moves to the first one that can (visible on the pill, the stored pick is kept)
  const [videoModelOff, setVideoModelOff] = useState<Record<string, string>>({});
  useEffect(() => {
    api.videoModels().then(({ choices }) => {
      setVideoModelOff(Object.fromEntries(choices.filter((c) => !c.available).map((c) => [c.id, c.reason ?? "not available"])));
      const first = choices.find((c) => c.available);
      setVideoModelState((v) => (first && !choices.find((c) => c.id === v)?.available ? first.id : v));
    }).catch(() => { /* older API: keep every choice; the API still refuses an unavailable one */ });
  }, []);
  const setVideoModel = (v: string) => {
    setVideoModelState(v);
    try { localStorage.setItem("fl:videoModel", v); } catch { /* ignore */ }
  };
  const [balance, setBalance] = useState<number | null>(null);
  const [showJump, setShowJump] = useState(false);
  const [films, setFilms] = useState<HeroFilm[]>([]);
  const [tutorials, setTutorials] = useState(false);
  const thread = useRef<HTMLDivElement>(null);
  const composer = useRef<ComposerHandle>(null);
  const nearBottom = useRef(true);

  useEffect(() => {
    if (!projectId) return;
    api.projectSession(projectId).then(setSession).catch(() => undefined).finally(() => setLoading(false));
  }, [projectId]);
  useEffect(() => { if (!projectId) api.hero().then(setFilms).catch(() => undefined); }, [projectId]);
  // ?example=<id> from the tutorials: fill in the idea and its settings (nothing is sent)
  useEffect(() => {
    const ex = TUTORIALS.find((t) => t.id === search.get("example"));
    if (!ex || projectId) return;
    setAspect(ex.aspect); setDuration(ex.durationSec);
    composer.current?.fill(ex.prompt);
  }, [search, projectId]);
  useEffect(() => { api.credits().then((c) => setBalance(c.available)).catch(() => undefined); }, [session?.status]);

  // live: agent.step / plan.ready on the project stream -> reload the stored thread (server timestamps)
  const reload = useCallback(() => { if (session) api.session(session.id).then(setSession).catch(() => undefined); }, [session?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!session) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const stop = connectLive(api.eventsUrl(session.projectId), {
      onOpen: () => reload(), // catch up on anything missed while disconnected
      onMessage: (data) => {
        const ev = JSON.parse(data) as { type?: string; status?: string };
        // planning events, and finished jobs (the session flips generating -> done on the server)
        if (ev.type === "agent.step" || ev.type === "plan.ready" || ev.status === "succeeded" || ev.status === "failed") { clearTimeout(t); t = setTimeout(reload, 300); }
      },
    }, { EventSource: EventSource as unknown as EventSourceCtor });
    return () => { stop(); clearTimeout(t); };
  }, [session?.projectId, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  // auto-scroll only if the reader is already near the bottom
  useEffect(() => {
    const el = thread.current;
    if (!el) return;
    if (nearBottom.current) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    else setShowJump(true);
  }, [session?.messages]);
  const onScroll = () => {
    const el = thread.current!;
    nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    setShowJump(!nearBottom.current && !!session);
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "/" && !(e.target as HTMLElement).closest("input,textarea,select")) { e.preventDefault(); composer.current?.focus(); } };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

  const send = async (text: string, attachmentIds: string[], _fictional?: boolean, referenceVideo?: { assetId: string; role: "structure" | "style" | "motion" | "world_a" }, inputs?: FilmInputs, answers?: { acks?: string[]; scriptFit?: "tighten" | "best_parts" }) => {
    try {
      nearBottom.current = true;
      if (!session) {
        const s = await api.createSession({ text, aspect, durationSec: duration, inputKind, workflow, ...(inputs ? { inputs } : {}), ...(planStyle !== "default" ? { style: planStyle } : {}), ...(planStyle === "ad" ? { adLook } : {}), ...(fps !== 24 ? { fps } : {}), ...(styleBible ? { styleBible } : {}), concepts, attachmentIds, fictional: true, videoModel: videoModel as VideoChoice, ...(referenceVideo ? { referenceVideo } : {}), ...(projectId ? { projectId } : {}), ...answers });
        setSession(s);
        router.replace(`/projects/${s.projectId}/quickstart`, { scroll: false });
      } else setSession(await api.sendMessage(session.id, text, attachmentIds));
    } catch (e) { toast.error((e as Error).message); }
  };
  const latestPlan = [...(session?.messages ?? [])].reverse().find((m) => m.kind === "plan" && !m.superseded)?.id;
  // Round 2c: an answer to a "Before we start" / approve / plan-card question. Client-side answers open something here
  // (a file picker, the composer, the Library); the rest go to the server, which looks the option up and continues.
  const answer = async (q: PreflightQuestion, o: PreflightOption, i: number) => {
    if (!session) return;
    if (o.patch.client === "attach") { composer.current?.attach(); return; }
    if (o.patch.client === "focus") { composer.current?.focus(); return; }
    if (o.patch.client === "library") { window.open("/assets", "_blank", "noopener"); return; }
    if (o.patch.info) return; // the card shows the line
    try { nearBottom.current = true; setSession(await api.answer(session.id, q.id, i)); } catch (e) { toast.error((e as Error).message); }
  };
  const lastProgress = [...(session?.messages ?? [])].reverse().find((m) => m.kind === "progress")?.id;
  const empty = !loading && !session;
  // compact link cards (an icon, a name, one line), sized to their content and centred, like the reference
  const card = "flex items-center gap-3 rounded-[12px] border border-line bg-white px-3.5 py-2.5 text-left transition-colors hover:border-line-strong hover:bg-ink";
  const icon = "grid h-8 w-8 shrink-0 place-items-center rounded-[9px] bg-ink-2 text-bone";
  // no films of the user's yet: the strip shows finalshot's own showcase films (the /launch picks)
  const shown = films.length ? films : SHOWCASE;

  return (
    <AppShell plan={session?.status === "planning" ? null : session?.plan}>
      <div className="relative h-full">
        <div ref={thread} onScroll={onScroll} className="h-full overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {empty ? (
            <div className="relative mx-auto flex min-h-full max-w-[1100px] flex-col justify-center px-4 py-12">
              <HeroStrip films={shown} />
              <h1 className="mt-9 text-center font-[family-name:var(--display)] text-[clamp(34px,4.2vw,52px)] font-semibold leading-[1.05] tracking-[-0.035em] text-bone">What&apos;s your film about?</h1>
              <div className="mx-auto mt-6 flex flex-wrap justify-center gap-2.5">
                {FLAGS.canvas && <Link href="/studio" className={card}><span className={icon}><Workflow size={15} aria-hidden /></span><span><span className="block text-[14px] font-semibold leading-tight">Canvas</span><span className="text-[13px] text-smoke">Build with full control</span></span></Link>}
                <Link href="/studio" className={card}><span className={icon}><Film size={15} aria-hidden /></span><span><span className="block text-[14px] font-semibold leading-tight">Films</span><span className="text-[13px] text-smoke">Watch what you&apos;ve made</span></span></Link>
                <button onClick={() => setTutorials(true)} className={card}><span className={icon}><BookOpen size={15} aria-hidden /></span><span><span className="block text-[14px] font-semibold leading-tight">Tutorials</span><span className="text-[13px] text-smoke">Learn by making an example</span></span></button>
              </div>
              <div className="relative mx-auto mt-6 w-full max-w-[860px]">
                <Composer ref={composer} hero disabled={false} aspect={aspect} duration={duration} videoModel={videoModel} videoModelOff={videoModelOff} inputKind={inputKind} onInputKind={pickInputKind} planStyle={planStyle} onPlanStyle={setPlanStyle} workflow={workflow} onWorkflow={pickWorkflow} adLook={adLook} onAdLook={setAdLook} fps={fps} onFps={setFps} styleBible={styleBible} onStyleBible={setStyleBible} concepts={concepts} onConcepts={setConcepts} onAspect={setAspect} onDuration={setDuration} onVideoModel={setVideoModel} onSend={send} />
              </div>
            </div>
          ) : (
            <div className="mx-auto max-w-[850px] space-y-5 px-4 pb-52 pt-4" aria-live="polite">
              {loading && <div className="h-24 rounded-2xl border border-line shimmer" />}
              {session?.messages.map((m) => {
                if (m.role === "user") return (
                  <div key={m.id} className="flex flex-col items-end gap-2">
                    {m.attachments?.some((a) => a.url) && <div className="flex gap-2">{m.attachments.map((a) => a.url && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img key={a.id} src={a.url} alt="reference" className="h-16 w-16 rounded-lg object-cover" />
                    ))}</div>}
                    <p className="max-w-[80%] whitespace-pre-wrap rounded-[22px] bg-ink-2 px-5 py-3 text-[15px] leading-relaxed">{m.text}</p>
                    {m.queued && <span className="text-[12px] text-smoke">Runs when this step finishes</span>}
                  </div>
                );
                if (m.kind === "steps") return <AgentStepCard key={m.id} msg={m} />;
                if (m.kind === "question") return <QuestionCard key={m.id} title={m.stage === "start" ? "Before we start" : "One thing first"} questions={m.superseded ? [] : m.questions ?? []} answered={m.answered} live={!m.superseded} onPick={answer} />;
                if (m.kind === "concepts" && m.offer) {
                  const live = session.status === "concepts" && !m.superseded;
                  const act = (fn: () => Promise<Session>) => async () => { try { nearBottom.current = true; setSession(await fn()); } catch (e) { toast.error((e as Error).message); } };
                  return <ConceptCard key={m.id} msg={m} live={live}
                    onUse={(i) => act(() => api.chooseConcept(session.id, { index: i }))()}
                    onRegenerate={act(() => api.regenerateConcepts(session.id))}
                    onSkip={m.offer.mode === "script" ? act(() => api.chooseConcept(session.id, { skip: true })) : undefined} />;
                }
                if (m.kind === "plan") return <PlanCard key={m.id} msg={m} aspect={session.aspect} limits={session.limits} estimate={m.id === latestPlan ? session.estimate : null} live={m.id === latestPlan} status={session.status} balance={balance} sessionId={session.id}
                  onAnswer={answer}
                  onFix={async (problem) => { try { setSession(await api.sendMessage(session.id, `Fix this in the plan, keep everything else: ${problem}`, [])); } catch (e) { toast.error((e as Error).message); } }}
                  onSave={async (plan) => { try { const s = await api.editPlan(session.id, plan); setSession(s); if (s.needsAnswer?.length) toast.message("One thing first: see the plan card"); else toast.success("Plan updated"); } catch (e) { toast.error((e as Error).message); } }}
                  onMakeFictional={async (names) => { try { setSession(await api.sendMessage(session.id, `Replace ${names.join(", ")} with fictional people who look clearly different; keep everything else the same.`, [])); } catch (e) { toast.error((e as Error).message); } }}
                  onApprove={async () => {
                    try { const s = await api.approveSession(session.id); setSession(s); }
                    catch (e) { toast.error((e as Error).message); }
                  }} />;
                // Part D: the keyframe storyboard (approve / redo / edit, Animate, Cancel film) above the movie card
                if (m.kind === "progress") return m.id === lastProgress
                  ? <div key={m.id} className="space-y-5">
                      {session.plan && (session.status === "generating" || session.status === "done") && <StoryboardCard session={session} onSession={setSession} />}
                      <MovieCard projectId={session.projectId} sessionId={session.id} title={session.plan?.title ?? ""} aspect={session.aspect} onRemade={reload} />
                    </div>
                  : null;
                return <p key={m.id} className="text-[15px] text-bone">{m.text}</p>;
              })}
            </div>
          )}
        </div>
        {showJump && <button aria-label="Scroll to latest" onClick={() => { nearBottom.current = true; thread.current?.scrollTo({ top: thread.current.scrollHeight, behavior: "smooth" }); setShowJump(false); }} className="absolute bottom-40 left-1/2 z-10 grid h-10 w-10 -translate-x-1/2 place-items-center rounded-full bg-bone text-kohl shadow-lg"><ArrowDown size={18} /></button>}
        {!empty && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-kohl via-kohl/90 to-transparent pb-5 pt-16">
            <div className="pointer-events-auto mx-auto max-w-[820px] px-4">
              {/* gap 3: the film's picked model cannot run here (e.g. FAL_KEY removed): said, never swapped silently */}
              {session?.videoModelNote && <p role="status" className="mb-2 text-center text-[12px] text-smoke">{session.videoModelNote}</p>}
              <Composer ref={composer} hero={false} disabled={false} lockSettings aspect={session?.aspect ?? aspect} duration={session?.durationSec ?? duration} videoModel={session?.videoModel ?? videoModel} onAspect={setAspect} onDuration={setDuration} onVideoModel={setVideoModel} onSend={send} />
            </div>
          </div>
        )}
      </div>
      {tutorials && <TutorialsModal onClose={() => setTutorials(false)} />}
    </AppShell>
  );
}
