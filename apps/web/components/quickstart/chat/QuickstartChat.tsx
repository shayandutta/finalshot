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
import { AgentStepCard } from "./AgentStepCard";
import { Composer, type ComposerHandle } from "./Composer";
import { MovieCard } from "./MovieCard";
import { PlanCard } from "./PlanCard";

/** Up to 5 films, the middle one large and playing, the others stacked behind it (only real films, never placeholders). */
function HeroStrip({ films }: { films: HeroFilm[] }) {
  const [at, setAt] = useState(0);
  useEffect(() => {
    if (films.length < 2 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => setAt((a) => (a + 1) % films.length), 7000);
    return () => clearInterval(t);
  }, [films.length]);
  if (films.length === 0) return null;
  const slots = [-2, -1, 0, 1, 2];
  return (
    <div className="relative mx-auto h-[340px] w-full max-w-[1400px]" aria-label="Films made with frameloop">
      {slots.map((offset) => {
        if (films.length < 5 && Math.abs(offset) > Math.floor(films.length / 2)) return null;
        const f = films[(at + offset + films.length * 5) % films.length]!;
        const center = offset === 0;
        const w = center ? 570 : Math.abs(offset) === 1 ? 300 : 240;
        const h = center ? 340 : Math.abs(offset) === 1 ? 276 : 216;
        return (
          <div key={`${offset}-${f.url}`} className="absolute top-1/2 overflow-hidden rounded-2xl border border-[#2A2A2A] bg-[#0A0A0A] shadow-2xl transition-all duration-700"
            style={{ width: w, height: h, left: `calc(50% + ${offset * 330 - (center ? 0 : Math.sign(offset) * 20)}px - ${w / 2}px)`, transform: "translateY(-50%)", zIndex: 10 - Math.abs(offset) }}>
            <video src={f.url} poster={f.poster} muted loop playsInline autoPlay={center} preload="metadata" className="h-full w-full object-cover" aria-label={f.title} />
          </div>
        );
      })}
    </div>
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
  const [duration, setDuration] = useState(20);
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

  const send = async (text: string, attachmentIds: string[]) => {
    try {
      nearBottom.current = true;
      if (!session) {
        const s = await api.createSession({ text, aspect, durationSec: duration, attachmentIds, fictional: true });
        setSession(s);
        router.replace(`/projects/${s.projectId}/quickstart`, { scroll: false });
      } else setSession(await api.sendMessage(session.id, text, attachmentIds));
    } catch (e) { toast.error((e as Error).message); }
  };
  const latestPlan = [...(session?.messages ?? [])].reverse().find((m) => m.kind === "plan" && !m.superseded)?.id;
  const lastProgress = [...(session?.messages ?? [])].reverse().find((m) => m.kind === "progress")?.id;
  const empty = !loading && !session;
  const card = "flex items-center gap-4 rounded-2xl border border-[#242424] bg-[#0E0E0E]/90 px-5 py-4 text-left hover:border-[#333] hover:bg-[#121212]";

  return (
    <AppShell plan={session?.status === "planning" ? null : session?.plan}>
      <div className="relative h-full">
        <div ref={thread} onScroll={onScroll} className="h-full overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {empty ? (
            <div className="mx-auto flex min-h-full max-w-[1120px] flex-col justify-center px-4 pb-16">
              <HeroStrip films={films} />
              <h1 className={`text-center text-[56px] font-semibold leading-[1.05] tracking-[-0.02em] ${films.length ? "mt-14" : ""}`}>What&apos;s your film about?</h1>
              <div className="mx-auto mt-10 grid w-full max-w-[1110px] gap-3 sm:grid-cols-3">
                <Link href="/studio" className={card}><span className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-[#2A2A2A]"><Workflow size={18} aria-hidden /></span><span><span className="block text-[17px] font-semibold">Canvas</span><span className="text-[15px] text-[#8A8A8A]">Build with full control</span></span></Link>
                <Link href="/studio" className={card}><span className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-[#2A2A2A]"><Film size={18} aria-hidden /></span><span><span className="block text-[17px] font-semibold">Films</span><span className="text-[15px] text-[#8A8A8A]">Watch what you&apos;ve made</span></span></Link>
                <button onClick={() => setTutorials(true)} className={card}><span className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-[#2A2A2A]"><BookOpen size={18} aria-hidden /></span><span><span className="block text-[17px] font-semibold">Tutorials</span><span className="text-[15px] text-[#8A8A8A]">Learn by making an example</span></span></button>
              </div>
              <div className="mx-auto mt-4 w-full max-w-[1110px]">
                <Composer ref={composer} hero disabled={false} aspect={aspect} duration={duration} onAspect={setAspect} onDuration={setDuration} onSend={send} />
              </div>
            </div>
          ) : (
            <div className="mx-auto max-w-[820px] space-y-6 px-4 pb-52 pt-2" aria-live="polite">
              {loading && <div className="h-24 rounded-2xl border border-[#242424] shimmer" />}
              {session?.messages.map((m) => {
                if (m.role === "user") return (
                  <div key={m.id} className="flex flex-col items-end gap-2">
                    {m.attachments?.some((a) => a.url) && <div className="flex gap-2">{m.attachments.map((a) => a.url && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img key={a.id} src={a.url} alt="reference" className="h-16 w-16 rounded-lg object-cover" />
                    ))}</div>}
                    <p className="max-w-[80%] rounded-[22px] bg-[#1C1C1C] px-5 py-3 text-[16px]">{m.text}</p>
                  </div>
                );
                if (m.kind === "steps") return <AgentStepCard key={m.id} msg={m} />;
                if (m.kind === "plan") return <PlanCard key={m.id} msg={m} aspect={session.aspect} limits={session.limits} estimate={m.id === latestPlan ? session.estimate : null} live={m.id === latestPlan} status={session.status} balance={balance}
                  onSave={async (plan) => { try { setSession(await api.editPlan(session.id, plan)); toast.success("Plan updated"); } catch (e) { toast.error((e as Error).message); } }}
                  onApprove={async () => {
                    try { const s = await api.approveSession(session.id); setSession(s); }
                    catch (e) { toast.error((e as Error).message); }
                  }} />;
                if (m.kind === "progress") return m.id === lastProgress
                  ? <MovieCard key={m.id} projectId={session.projectId} sessionId={session.id} title={session.plan?.title ?? ""} aspect={session.aspect} onRemade={reload} />
                  : null;
                return <p key={m.id} className="text-[16px] text-[#EDEDED]">{m.text}</p>;
              })}
            </div>
          )}
        </div>
        {showJump && <button aria-label="Scroll to latest" onClick={() => { nearBottom.current = true; thread.current?.scrollTo({ top: thread.current.scrollHeight, behavior: "smooth" }); setShowJump(false); }} className="absolute bottom-40 left-1/2 z-10 grid h-10 w-10 -translate-x-1/2 place-items-center rounded-full bg-white text-black shadow-lg"><ArrowDown size={18} /></button>}
        {!empty && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black via-black/90 to-transparent pb-5 pt-16">
            <div className="pointer-events-auto mx-auto max-w-[820px] px-4">
              <Composer ref={composer} hero={false} disabled={session?.status === "planning" || session?.status === "generating"} lockSettings aspect={session?.aspect ?? aspect} duration={session?.durationSec ?? duration} onAspect={setAspect} onDuration={setDuration} onSend={send} />
            </div>
          </div>
        )}
      </div>
      {tutorials && <TutorialsModal onClose={() => setTutorials(false)} />}
    </AppShell>
  );
}
