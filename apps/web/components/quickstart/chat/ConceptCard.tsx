"use client";
import type { ChatMessage, ConceptScore } from "@frameloop/shared";
import { Check, RefreshCw, Sparkles } from "lucide-react";
import { useState } from "react";

const DEVICE_LABEL: Record<string, string> = {
  acceleration: "Acceleration", loop: "Loop", reversal: "Reversal", cross_cut: "Cross-cut", one_take_illusion: "One-take illusion", scale_shift: "Scale shift",
};
const CRITERIA: { key: keyof Pick<ConceptScore, "surprise" | "clarity" | "emotionalTurn" | "feasibility">; label: string; title: string }[] = [
  { key: "surprise", label: "Surprise", title: "Is the world rule fresh?" },
  { key: "clarity", label: "Clarity", title: "Is it understood in seconds, without words?" },
  { key: "emotionalTurn", label: "Turn", title: "Does the payoff land and reframe the opening?" },
  { key: "feasibility", label: "Feasible", title: "Can our engine film it: wide shots, small subjects, one close-up, clips of at most 5 s" },
];

/**
 * Part 1 Creative Director: the 3 concepts with the judge's scores; the judge's pick is marked. "Use this one"
 * continues planning with it, "Regenerate" asks for 3 new ones; in Script mode the layer can be skipped.
 */
export function ConceptCard({ msg, live, onUse, onRegenerate, onSkip }: {
  msg: ChatMessage; live: boolean;
  onUse: (index: number) => Promise<void>; onRegenerate: () => Promise<void>; onSkip?: () => Promise<void>;
}) {
  const offer = msg.offer!;
  const [busy, setBusy] = useState<string | null>(null);
  const run = (key: string, fn: () => Promise<void>) => async () => { setBusy(key); try { await fn(); } finally { setBusy(null); } };
  const decided = offer.chosen !== undefined || offer.skipped;

  return (
    <section aria-label="Concepts" className={`w-full motion-safe:animate-[rise_250ms_ease-out] ${msg.superseded ? "opacity-55" : ""}`}>
      {msg.text && <p className="mb-3 text-[15px] text-bone">{msg.text}</p>}
      <div className="grid gap-3 md:grid-cols-3">
        {offer.concepts.map((c, i) => {
          const s = offer.scores.find((x) => x.index === i);
          const pick = i === offer.selected;
          const chosen = offer.chosen === i;
          const dim = decided && !chosen;
          return (
            <article key={i} className={`flex flex-col rounded-[12px] border bg-ink px-4 pb-4 pt-4 ${chosen ? "border-bone" : pick && !decided ? "border-line-strong" : "border-line"} ${dim ? "opacity-55" : ""}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-line-strong px-2.5 py-0.5 text-[12px] text-bone/80">{DEVICE_LABEL[c.device] ?? c.device}</span>
                {pick && offer.scores.length > 0 && <span className="inline-flex items-center gap-1 text-[12px] text-smoke"><Sparkles size={12} aria-hidden /> Judge&apos;s pick</span>}
                {chosen && <span className="inline-flex items-center gap-1 text-[12px] text-ok"><Check size={12} aria-hidden /> Chosen</span>}
              </div>
              <h3 className="mt-3 font-serif text-[24px] leading-[1.15]">{c.title}</h3>
              <p className="mt-2 text-[14px] leading-[1.6] text-bone/85">{c.logline}</p>
              <dl className="mt-3 space-y-2 text-[13px] leading-[1.5]">
                <div><dt className="text-smoke">World rule</dt><dd className="text-bone/85">{c.worldRule}</dd></div>
                <div><dt className="text-smoke">Motif · anchor</dt><dd className="text-bone/85">{c.motif} · {c.anchorObject}</dd></div>
                <div><dt className="text-smoke">Transitions</dt><dd className="text-bone/85">{c.transitionLanguage}</dd></div>
                <div><dt className="text-smoke">Sound</dt><dd className="text-bone/85">{c.sound}</dd></div>
                <div><dt className="text-smoke">Payoff</dt><dd className="text-bone/85">{c.payoff}</dd></div>
              </dl>
              {s ? (
                <div className="mt-4 border-t border-line pt-3">
                  <div className="flex items-baseline justify-between">
                    <span className="text-[12px] text-smoke">Judge</span>
                    <span className="text-[14px] font-medium tabular-nums">{s.total ?? s.surprise + s.clarity + s.emotionalTurn + s.feasibility}/40</span>
                  </div>
                  <ul className="mt-1.5 grid grid-cols-4 gap-1 text-center">
                    {CRITERIA.map((k) => (
                      <li key={k.key} title={k.title} className="rounded-[6px] bg-ink-2 py-1">
                        <span className="block text-[14px] tabular-nums">{s[k.key]}</span>
                        <span className="block text-[11px] text-smoke">{k.label}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-2 text-[12px] leading-[1.5] text-smoke">{s.note}</p>
                </div>
              ) : <p className="mt-4 border-t border-line pt-3 text-[12px] text-smoke" title="The judge did not answer">not scored</p>}
              {live && !decided && (
                <button disabled={!!busy} onClick={run(`use-${i}`, () => onUse(i))}
                  className={`mt-4 h-10 rounded-[6px] px-4 text-[14px] font-medium disabled:opacity-50 ${pick ? "bg-bone text-kohl hover:opacity-90" : "border border-line-strong text-bone hover:bg-ink-2"}`}>
                  {busy === `use-${i}` ? "Starting…" : "Use this one"}
                </button>
              )}
            </article>
          );
        })}
      </div>
      {live && !decided && (
        <div className="mt-3 flex flex-wrap items-center gap-4">
          <button disabled={!!busy} onClick={run("regen", onRegenerate)} className="inline-flex h-9 items-center gap-1.5 rounded-full border border-line-strong px-4 text-[14px] text-bone hover:bg-ink-2 disabled:opacity-50">
            <RefreshCw size={14} aria-hidden /> {busy === "regen" ? "Regenerating…" : "Regenerate"}
          </button>
          {onSkip && <button disabled={!!busy} onClick={run("skip", onSkip)} className="text-[14px] text-smoke hover:text-bone disabled:opacity-50">Skip: plan my script without a concept</button>}
          <span className="text-[13px] text-smoke">Or type below to steer the next three.</span>
        </div>
      )}
      {offer.skipped && <p className="mt-3 text-[13px] text-smoke">Planned without a concept.</p>}
    </section>
  );
}
