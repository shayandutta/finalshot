"use client";
import type { ChatMessage, StepState } from "@frameloop/shared";
import { Check, ChevronDown, X } from "lucide-react";
import { useEffect, useState } from "react";

const secs = (a?: string, b?: string) => (a ? Math.max(0, Math.round(((b ? Date.parse(b) : Date.now()) - Date.parse(a)) / 1000)) : 0);

/** The four rows the user sees; our six real steps fold into them (plan + check + estimate = storyboard). */
const ROWS = [
  { label: "Reading conversation", ids: ["read"] },
  { label: "Understanding request", ids: ["understand"] },
  { label: "Developing concepts", ids: ["concept"] },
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
      <button onClick={() => setOpen(true)} className="flex items-center gap-2 text-[15px] text-smoke hover:text-bone" aria-expanded={false}>
        <Check size={15} className="text-ok" aria-hidden /> {msg.summary ?? `Movie planning · ${elapsed}s`} <ChevronDown size={14} aria-hidden />
      </button>
    );
  }
  return (
    <section className="w-full max-w-[384px] rounded-[10px] border border-line bg-ink px-4 py-3.5 motion-safe:animate-[rise_250ms_ease-out]" aria-label="Movie planning">
      <header className="mb-3 flex items-center justify-between">
        <span className="text-[15px]">Movie planning</span>
        <span className="text-[14px] text-smoke" aria-label={`${elapsed} seconds`}>{elapsed}s</span>
      </header>
      <ol className="space-y-2">
        {ROWS.filter((row) => steps.some((s) => (row.ids as readonly string[]).includes(s.id))).map((row) => {
          const st = rowStatus(steps, row.ids);
          const note = steps.filter((s) => (row.ids as readonly string[]).includes(s.id) && s.note && s.status !== "pending").at(-1)?.note;
          return (
            <li key={row.label} className="flex items-start gap-3 text-[14px]">
              <span className="mt-[3px] grid h-4 w-4 shrink-0 place-items-center" aria-hidden>
                {st === "done" && <Check size={14} className="text-bone/80 motion-safe:animate-[pop_200ms_ease-out]" />}
                {st === "active" && <span className="h-3.5 w-3.5 rounded-full border-2 border-bone/25 border-t-bone motion-safe:animate-spin" />}
                {st === "error" && <X size={15} className="text-bad" />}
                {st === "pending" && <span className="h-1.5 w-1.5 rounded-full bg-line-strong" />}
              </span>
              <span className={st === "active" ? "text-bone" : st === "pending" ? "text-smoke" : st === "error" ? "text-bad" : "text-bone/80"}>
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
