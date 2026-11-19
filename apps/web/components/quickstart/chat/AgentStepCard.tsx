"use client";
import { AGENT_STEPS, type ChatMessage } from "@frameloop/shared";
import { Check, ChevronDown, X } from "lucide-react";
import { useEffect, useState } from "react";

const secs = (a?: string, b?: string) => (a ? Math.max(0, Math.round(((b ? Date.parse(b) : Date.now()) - Date.parse(a)) / 1000)) : 0);

/** The live "thinking" panel: phase title, server-timed elapsed clock, step list; collapses when done. */
export function AgentStepCard({ msg }: { msg: ChatMessage }) {
  const steps = msg.steps ?? [];
  const running = steps.some((s) => s.status === "active");
  const done = !running && steps.every((s) => s.status === "done");
  const [open, setOpen] = useState(!done);
  const [, tick] = useState(0);
  useEffect(() => { if (!running) return; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [running]);
  useEffect(() => { if (done) setOpen(false); }, [done]);

  const first = steps.find((s) => s.startedAt)?.startedAt;
  const lastEnd = [...steps].reverse().find((s) => s.endedAt)?.endedAt;
  const current = steps.find((s) => s.status === "active") ?? [...steps].reverse().find((s) => s.status !== "pending");
  const phase = AGENT_STEPS.find((d) => d.id === current?.id)?.phase ?? "Understanding request";

  if (done && !open) {
    return (
      <button onClick={() => setOpen(true)} className="flex items-center gap-2 text-[15px] text-[#8A8A8A] hover:text-[#EDEDED]">
        <Check size={15} className="text-[#3DDC84]" aria-hidden /> {msg.summary ?? "Planned"} <ChevronDown size={14} aria-hidden />
      </button>
    );
  }
  return (
    <section className="w-full max-w-[520px] rounded-xl border border-[#242424] bg-[#0C0C0C] p-4 motion-safe:animate-[rise_250ms_ease-out]" aria-label="Agent progress">
      <header className="mb-3 flex items-center justify-between text-[15px]">
        <span className="font-medium">{done ? "Planned" : phase}</span>
        <span className="font-mono text-sm text-[#8A8A8A]">{secs(first, running ? undefined : lastEnd)}s</span>
      </header>
      <ol className="space-y-2">
        {steps.map((s) => {
          const label = AGENT_STEPS.find((d) => d.id === s.id)?.label ?? s.id;
          return (
            <li key={s.id} className="flex items-start gap-2.5 text-[15px]">
              <span className="mt-0.5 grid h-4 w-4 shrink-0 place-items-center" aria-hidden>
                {s.status === "done" && <Check size={15} className="text-[#8A8A8A] motion-safe:animate-[pop_200ms_ease-out]" />}
                {s.status === "active" && <span className="h-3.5 w-3.5 rounded-full border-2 border-[#EDEDED]/30 border-t-[#EDEDED] motion-safe:animate-spin" />}
                {s.status === "error" && <X size={15} className="text-[#FF5A5A]" />}
              </span>
              <span className={s.status === "active" ? "text-[#EDEDED]" : s.status === "pending" ? "text-[#555]" : s.status === "error" ? "text-[#FF5A5A]" : "text-[#8A8A8A]"}>
                {label}
                {s.note && s.status !== "pending" && <span className="block text-[13px] text-[#8A8A8A]">{s.note}</span>}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
