"use client";
import { ArrowDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AppShell } from "@/components/shell/AppShell";
import { connectLive, type EventSourceCtor } from "@frameloop/shared";
import { api, type Session } from "@/lib/api";
import { AgentStepCard } from "./AgentStepCard";
import { Composer, type ComposerHandle } from "./Composer";
import { PlanCard } from "./PlanCard";
import { ProgressCard } from "./ProgressCard";

/** Chat-style Quickstart (QUICKSTART_CHAT): thread + agent cards + plan + live progress, composer at the bottom. */
export function QuickstartChat({ projectId }: { projectId?: string }) {
  const router = useRouter();
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(!!projectId);
  const [aspect, setAspect] = useState("16:9");
  const [duration, setDuration] = useState(20);
  const [balance, setBalance] = useState<number | null>(null);
  const [showJump, setShowJump] = useState(false);
  const thread = useRef<HTMLDivElement>(null);
  const composer = useRef<ComposerHandle>(null);
  const nearBottom = useRef(true);

  useEffect(() => {
    if (!projectId) return;
    api.projectSession(projectId).then(setSession).catch(() => undefined).finally(() => setLoading(false));
  }, [projectId]);
  useEffect(() => { api.credits().then((c) => setBalance(c.available)).catch(() => undefined); }, [session?.status]);

  // live: agent.step / plan.ready on the project stream -> reload the stored thread (server timestamps)
  const reload = useCallback(() => { if (session) api.session(session.id).then(setSession).catch(() => undefined); }, [session?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!session) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const stop = connectLive(api.eventsUrl(session.projectId), {
      onOpen: () => reload(), // catch up on anything missed while disconnected
      onMessage: (data) => { const ev = JSON.parse(data) as { type?: string }; if (ev.type === "agent.step" || ev.type === "plan.ready") { clearTimeout(t); t = setTimeout(reload, 120); } },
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
    if (nearBottom.current) setShowJump(false);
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

  return (
    <AppShell plan={session?.status === "planning" ? null : session?.plan}>
      {/* D8: ONE scroll container (the whole main area), scrollbar hidden; composer pinned below with a fade */}
      <div className="relative h-full">
        <div ref={thread} onScroll={onScroll} className="h-full overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div className="mx-auto max-w-[820px] space-y-5 px-4 pb-48 pt-20" aria-live="polite">
          {loading && <div className="h-24 rounded-xl border border-[#242424] shimmer" />}
          {!loading && !session && (
            <div className="grid min-h-[60vh] place-items-center text-center">
              <div><p className="font-serif text-5xl">What's your film about?</p><p className="mt-3 text-[#8A8A8A]">Describe a story or one moment. You'll review the plan and the cost before anything is generated.</p></div>
            </div>
          )}
          {session?.messages.map((m) => {
            if (m.role === "user") return (
              <div key={m.id} className="flex flex-col items-end gap-2">
                {m.attachments?.some((a) => a.url) && <div className="flex gap-2">{m.attachments.map((a) => a.url && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img key={a.id} src={a.url} alt="reference" className="h-16 w-16 rounded-lg object-cover" />
                ))}</div>}
                <p className="max-w-[80%] rounded-[20px] bg-[#1A1A1A] px-5 py-3 text-[16px]">{m.text}</p>
              </div>
            );
            if (m.kind === "steps") return <AgentStepCard key={m.id} msg={m} />;
            if (m.kind === "plan") return <PlanCard key={m.id} msg={m} projectId={session.projectId} aspect={session.aspect} limits={session.limits} live={m.id === latestPlan} status={session.status} balance={balance}
              onSave={async (plan) => { try { setSession(await api.editPlan(session.id, plan)); toast.success("Plan updated"); } catch (e) { toast.error((e as Error).message); } }}
              onApprove={async () => {
                try { const s = await api.approveSession(session.id); setSession(s); toast.success(`${s.jobs} jobs queued`); }
                catch (e) { toast.error((e as Error).message); }
              }} />;
            if (m.kind === "progress") return <ProgressCard key={m.id} projectId={session.projectId} aspect={session.aspect} />;
            return <p key={m.id} className="text-[16px] text-[#EDEDED]">{m.text}</p>;
          })}
        </div>
        </div>
        {showJump && <button aria-label="Scroll to latest" onClick={() => { nearBottom.current = true; thread.current?.scrollTo({ top: thread.current.scrollHeight, behavior: "smooth" }); setShowJump(false); }} className="absolute bottom-40 left-1/2 z-10 grid h-9 w-9 -translate-x-1/2 place-items-center rounded-full bg-white text-black shadow-lg"><ArrowDown size={17} /></button>}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black via-black/90 to-transparent pb-5 pt-16">
          <div className="pointer-events-auto mx-auto max-w-[820px] px-4">
          <Composer ref={composer} first={!session} disabled={session?.status === "planning" || session?.status === "generating"} aspect={session?.aspect ?? aspect} duration={session?.durationSec ?? duration} onAspect={setAspect} onDuration={setDuration} onSend={send} />
          </div>
        </div>
      </div>
    </AppShell>
  );
}
