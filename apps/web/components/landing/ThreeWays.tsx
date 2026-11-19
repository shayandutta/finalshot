"use client";
import type { Landing } from "@frameloop/shared";
import { motion, useInView, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { CanvasDiagram, CheckFixDiagram, QuickstartDiagram } from "./Diagrams";
import { Headline } from "./Reveal";

const ADVANCE_MS = 7000;

/** Vertical tabs in huge type; auto-advance with a filling bar; ARIA tablist; arrow keys. */
export function ThreeWays({ data }: { data: Landing["threeWays"] }) {
  const reduce = useReducedMotion();
  const [active, setActive] = useState(0);
  const [paused, setPaused] = useState(false);
  const [cycle, setCycle] = useState(0); // restarts the progress bar
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const section = useRef<HTMLElement>(null);
  const inView = useInView(section, { amount: 0.3 });

  useEffect(() => {
    if (reduce || paused || !inView) return;
    const t = setTimeout(() => select((active + 1) % data.tabs.length), ADVANCE_MS);
    return () => clearTimeout(t);
  }, [active, paused, reduce, inView, cycle, data.tabs.length]); // eslint-disable-line react-hooks/exhaustive-deps

  function select(i: number, focus = false) {
    setActive(i);
    setCycle((c) => c + 1);
    if (focus) tabs.current[i]?.focus();
  }
  const onKey = (e: React.KeyboardEvent) => {
    const n = data.tabs.length;
    if (["ArrowDown", "ArrowRight"].includes(e.key)) { e.preventDefault(); select((active + 1) % n, true); }
    if (["ArrowUp", "ArrowLeft"].includes(e.key)) { e.preventDefault(); select((active - 1 + n) % n, true); }
  };
  const tab = data.tabs[active]!;

  return (
    <section ref={section} className="section-pad" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)} onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}>
      <div className="wrap">
        <Headline lines={data.headline} className="t-section" />
        <div className="mt-16 grid gap-10 lg:grid-cols-[2fr_3fr]">
          <div role="tablist" aria-label="Ways to make a film" aria-orientation="vertical" onKeyDown={onKey} className="flex gap-2 overflow-x-auto lg:block lg:overflow-visible">
            {data.tabs.map((t, i) => {
              const on = i === active;
              return (
                <button key={t.id} ref={(el) => { tabs.current[i] = el; }} role="tab" id={`tab-${t.id}`} aria-selected={on} aria-controls={`panel-${t.id}`} tabIndex={on ? 0 : -1}
                  onClick={() => select(i)}
                  className={`display relative shrink-0 rounded-full border border-[var(--border)] px-5 py-2 text-left text-lg lg:block lg:w-full lg:rounded-none lg:border-x-0 lg:border-b-0 lg:px-6 lg:py-6 lg:text-[clamp(40px,5vw,96px)] ${on ? "bg-white/[0.04] text-[var(--text)]" : "text-[var(--text-dim)] hover:text-text-muted"}`}>
                  {on && <span className="absolute inset-y-0 left-0 hidden w-[2px] overflow-hidden bg-white/10 lg:block">
                    <motion.span key={cycle} className="block w-full bg-[var(--text)]" initial={{ height: reduce || paused ? "100%" : "0%" }} animate={{ height: "100%" }} transition={{ duration: reduce || paused ? 0 : ADVANCE_MS / 1000, ease: "linear" }} />
                  </span>}
                  {t.label}
                </button>
              );
            })}
          </div>
          <div role="tabpanel" id={`panel-${tab.id}`} aria-labelledby={`tab-${tab.id}`} tabIndex={0} className="min-w-0">
            <p className="max-w-xl text-[clamp(18px,1.4vw,22px)] text-text-muted"><strong className="font-medium text-[var(--text)]">{tab.lead}</strong> {tab.body}</p>
            <div key={tab.id} className="mt-10">{inView && <>
              {tab.id === "canvas" && <CanvasDiagram />}
              {tab.id === "quickstart" && <QuickstartDiagram prompt={data.samplePrompt} />}
              {tab.id === "check" && <CheckFixDiagram />}
            </>}</div>
          </div>
        </div>
      </div>
    </section>
  );
}
