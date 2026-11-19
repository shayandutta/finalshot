"use client";
import type { ChatMessage, StepState } from "@frameloop/shared";
import { Check, ChevronDown, X } from "lucide-react";
import { useEffect, useState } from "react";

const secs = (a?: string, b?: string) => (a ? Math.max(0, Math.round(((b ? Date.parse(b) : Date.now()) - Date.parse(a)) / 1000)) : 0);

/** The four rows the user sees; our six real steps fold into them (plan + check + estimate = storyboard). */
const ROWS = [
  { label: "Reading conversation", ids: ["read"] },
  { label: "Understanding request", ids: ["understand"] },
  { label: "Planning storyboard", ids: ["plan", "check", "estimate"] },
  { label: "Saving response", ids: ["save"] },
] as const;

function rowStatus(steps: StepState[], ids: readonly string[]): StepState["status"] {
  const mine = steps.filter((s) => ids.includes(s.id));
  if (mine.some((s) => s.status === "error")) return "error";
  if (mine.length && mine.every((s) => s.status === "done")) return "done";
  if (mine.some((s) => s.status === "active" || s.status === "done")) return "active";
  return "pending";
}

/** "Movie planning": live timer, four steps (spinner / check / dim); folds to one line when done. */
export function AgentStepCard({ msg }: { msg: ChatMessage }) {
  const steps = msg.steps ?? [];
  const running = steps.some((s) => s.status === "active");
  const failed = steps.some((s) => s.status === "error");
  const done = !running && steps.length > 0 && steps.every((s) => s.status === "done");
  const [open, setOpen] = useState(!done);
  const [, tick] = useState(0);
  useEffect(() => { if (!running) return; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [running]);
  useEffect(() => { if (done) setOpen(false); }, [done]);

  const first = steps.find((s) => s.startedAt)?.startedAt;
  const lastEnd = [...steps].reverse().find((s) => s.endedAt)?.endedAt;
  const elapsed = secs(first, running ? undefined : lastEnd);

  if (done && !open) {
    return (
      <button onClick={() => setOpen(true)} className="flex items-center gap-2 text-[15px] text-[#8A8A8A] hover:text-[#EDEDED]" aria-expanded={false}>
        <Check size={15} className="text-[#3DDC84]" aria-hidden /> {msg.summary ?? `Movie planning · ${elapsed}s`} <ChevronDown size={14} aria-hidden />
      </button>
    );
  }
  return (
    <section className="w-full max-w-[520px] rounded-2xl border border-[#242424] bg-[#0E0E0E] px-5 py-4 motion-safe:animate-[rise_250ms_ease-out]" aria-label="Movie planning">
      <header className="mb-3.5 flex items-center justify-between">
        <span className="text-[16px] font-medium">Movie planning</span>
        <span className="font-mono text-[14px] text-[#8A8A8A]" aria-label={`${elapsed} seconds`}>{elapsed}s</span>
      </header>
      <ol className="space-y-2.5">
        {ROWS.map((row) => {
          const st = rowStatus(steps, row.ids);
          const note = steps.filter((s) => (row.ids as readonly string[]).includes(s.id) && s.note && s.status !== "pending").at(-1)?.note;
          return (
            <li key={row.label} className="flex items-start gap-3 text-[15px]">
              <span className="mt-[3px] grid h-4 w-4 shrink-0 place-items-center" aria-hidden>
                {st === "done" && <Check size={15} className="text-[#8A8A8A] motion-safe:animate-[pop_200ms_ease-out]" />}
                {st === "active" && <span className="h-3.5 w-3.5 rounded-full border-2 border-[#EDEDED]/25 border-t-[#EDEDED] motion-safe:animate-spin" />}
                {st === "error" && <X size={15} className="text-[#FF5A5A]" />}
                {st === "pending" && <span className="h-1.5 w-1.5 rounded-full bg-[#3A3A3A]" />}
              </span>
              <span className={st === "active" ? "text-[#EDEDED]" : st === "pending" ? "text-[#4A4A4A]" : st === "error" ? "text-[#FF5A5A]" : "text-[#8A8A8A]"}>
                {row.label}
                {note && (st === "error" || failed) && <span className="block text-[13px]">{note}</span>}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
