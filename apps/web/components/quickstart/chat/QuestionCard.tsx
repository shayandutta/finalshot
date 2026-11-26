"use client";
import type { PreflightOption, PreflightQuestion } from "@frameloop/shared";
import { Check, CircleHelp } from "lucide-react";
import { useState } from "react";

/**
 * Round 2c (Shayan 2026-11-26, "never reject, ask instead"): "Before we start". Each question names what does not fit,
 * with one-tap answers; the default ("Go anyway") is the filled button. Used under the composer (live, code-only, 0
 * tokens), in the thread (a session waiting for an answer) and on the plan card (the planner's own questions).
 */
export function QuestionCard({ title = "Before we start", questions, answered, live = true, onPick, compact }: {
  title?: string; questions: PreflightQuestion[]; answered?: { id: string; label: string }[]; live?: boolean; compact?: boolean;
  onPick: (q: PreflightQuestion, option: PreflightOption, index: number) => Promise<void> | void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [info, setInfo] = useState<Record<string, string>>({});
  if (!questions.length && !answered?.length) return null;
  const pick = (q: PreflightQuestion, o: PreflightOption, i: number) => async () => {
    if (o.patch.info) setInfo((x) => ({ ...x, [q.id]: o.patch.info! }));
    setBusy(`${q.id}:${i}`);
    try { await onPick(q, o, i); } finally { setBusy(null); }
  };
  return (
    <section aria-label={title} className={`w-full rounded-[12px] border border-line bg-ink motion-safe:animate-[rise_250ms_ease-out] ${compact ? "px-3.5 py-3" : "px-5 py-4"} ${live ? "" : "opacity-55"}`}>
      <p className="flex items-center gap-2 text-[13px] text-smoke"><CircleHelp size={14} aria-hidden /> {title}</p>
      {answered?.map((a) => <p key={a.id} className="mt-2 flex items-center gap-1.5 text-[13px] text-smoke"><Check size={13} aria-hidden className="text-ok" /> {a.label}</p>)}
      <ul className="mt-1">
        {questions.map((q) => (
          <li key={q.id} className="mt-2.5">
            <p className="text-[14.5px] leading-[1.5] text-bone">{q.text}</p>
            {live && (
              <div className="mt-2 flex flex-wrap gap-2">
                {q.options.map((o, i) => (
                  <button key={i} type="button" disabled={busy !== null} onClick={pick(q, o, i)} title={o.owner ? "Only the owner of this server can do this" : undefined}
                    className={`h-8 rounded-full px-3.5 text-[13px] transition-colors disabled:opacity-50 ${i === q.default ? "bg-bone font-medium text-kohl hover:opacity-90" : "border border-line-strong text-bone hover:bg-ink-2"}`}>
                    {o.label}{o.owner ? " (owner)" : ""}
                  </button>
                ))}
              </div>
            )}
            {info[q.id] && <p className="mt-2 rounded-[6px] bg-ink-2 px-3 py-2 font-mono text-[12.5px] text-bone/85">{info[q.id]}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}
