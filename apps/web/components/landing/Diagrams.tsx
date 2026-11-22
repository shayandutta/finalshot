"use client";
import type { MediaSlotData } from "@frameloop/shared";
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useState } from "react";
import { Mark } from "../brand/Brand";
import { MediaSlot } from "./MediaSlot";
import { EASE } from "./Reveal";

const s = (slot: string, ratio: MediaSlotData["ratio"], alt: string): MediaSlotData => ({ slot, kind: "image", ratio, alt });
const node = (i: number) => ({ initial: { opacity: 0, scale: 0.92 }, animate: { opacity: 1, scale: 1 }, transition: { duration: 0.5, ease: EASE, delay: i * 0.06 } });

/** An SVG curve that draws itself (stroke-dashoffset). Coordinates are % of the diagram box. */
function Curve({ d, delay = 0 }: { d: string; delay?: number }) {
  return (
    <motion.path d={d} fill="none" stroke="var(--border-strong)" strokeWidth={0.25} vectorEffect="non-scaling-stroke"
      initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.6, ease: EASE, delay }} />
  );
}
const Tag = ({ children }: { children: string }) => <p className="label mb-2 text-[10px] text-text-muted">{children}</p>;

export function CanvasDiagram() {
  return (
    <div className="relative grid grid-cols-[1fr_2fr_1.4fr] items-center gap-[4%]">
      <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
        {[30, 70].map((y, i) => <Curve key={y} d={`M 18 ${y} C 24 ${y}, 24 50, 28 50`} delay={0.3 + i * 0.06} />)}
        <Curve d="M 72 50 C 76 50, 76 50, 80 50" delay={0.5} />
      </svg>
      <div className="space-y-3"><Tag>Characters</Tag>{[0, 1].map((i) => <motion.div key={i} {...node(i)}><MediaSlot media={s(`diagram.char${i}`, "1/1", "Character sheet")} showLabel={false} className="rounded-lg" /></motion.div>)}</div>
      <div><Tag>Shots</Tag><div className="grid grid-cols-3 gap-2">{[0, 1, 2, 3, 4, 5].map((i) => <motion.div key={i} {...node(i + 2)}><MediaSlot media={s(`diagram.shot${i}`, "16/9", "Shot")} showLabel={false} className="rounded-md" /></motion.div>)}</div></div>
      <motion.div {...node(9)}><Tag>Final film</Tag><MediaSlot media={s("diagram.film", "16/9", "Final film")} showLabel={false} className="rounded-lg" /></motion.div>
    </div>
  );
}

export function QuickstartDiagram({ prompt }: { prompt: string }) {
  const reduce = useReducedMotion();
  const [n, setN] = useState(reduce ? prompt.length : 0);
  useEffect(() => {
    if (reduce) return;
    const t = setInterval(() => setN((x) => { if (x >= prompt.length) clearInterval(t); return Math.min(x + 1, prompt.length); }), 45);
    return () => clearInterval(t);
  }, [prompt, reduce]);
  return (
    <div className="grid items-center gap-6 md:grid-cols-[1.4fr_1fr_1.2fr]">
      <motion.div {...node(0)} className="rounded-full border border-[var(--border)] bg-white/[0.04] px-5 py-4 text-[15px]">
        <span className="text-text-muted">Create a </span>{prompt.slice(0, n)}<span className="ml-0.5 inline-block w-[2px] bg-[var(--text)] motion-safe:animate-[caret_1s_steps(1)_infinite]">&nbsp;</span>
      </motion.div>
      <motion.div {...node(1)} className="relative grid aspect-square place-items-center overflow-hidden rounded-2xl">
        <MediaSlot media={s("diagram.agent", "1/1", "Agent")} fill showLabel={false} />
        <div className="glass-2 relative grid h-2/3 w-2/3 place-items-center rounded-2xl"><Mark className="h-16 w-auto" /></div>
        <span className="label absolute bottom-3 text-[10px] text-text-muted">Agent</span>
      </motion.div>
      <motion.div {...node(2)}><Tag>Final film</Tag><MediaSlot media={s("diagram.qfilm", "16/9", "Final film")} showLabel={false} className="rounded-lg" /></motion.div>
    </div>
  );
}

const BADGES = [
  { ok: true, text: "✓ 9.1" }, { ok: true, text: "✓ 8.7" }, { ok: false, text: "✕ coat drifted" }, { ok: true, text: "✓ 9.4" }, { ok: true, text: "✓ 8.9" },
];

/** Badges appear one by one; the red frame then crossfades to its regenerated version and turns green. */
export function CheckFixDiagram() {
  const reduce = useReducedMotion();
  const [step, setStep] = useState(reduce ? 7 : 0);
  useEffect(() => {
    if (reduce) return;
    const t = setInterval(() => setStep((x) => { if (x >= 6) clearInterval(t); return Math.min(x + 1, 7); }), 550);
    return () => clearInterval(t);
  }, [reduce]);
  const fixed = step >= 7;
  return (
    <div className="grid grid-cols-5 gap-2">
      {BADGES.map((b, i) => {
        const red = !b.ok && !fixed;
        return (
          <motion.div key={i} {...node(i)} className="relative overflow-hidden rounded-md">
            <MediaSlot media={s(`diagram.frame${i}`, "3/4", `Checked frame ${i + 1}`)} showLabel={false} />
            {!b.ok && <motion.div className="absolute inset-0 bg-[radial-gradient(60%_60%_at_50%_40%,rgb(255_255_255/0.10),transparent)]" animate={{ opacity: fixed ? 1 : 0 }} transition={{ duration: 0.8 }} />}
            {step > i && (
              <motion.span initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
                className={`absolute left-1.5 top-1.5 rounded-full border px-2 py-0.5 text-[10px] font-medium backdrop-blur ${red ? "border-bad/60 bg-kohl/50 text-bad" : "border-ok/60 bg-kohl/50 text-ok"}`}>
                {fixed && !b.ok ? "✓ 9.0 fixed" : b.text}
              </motion.span>
            )}
          </motion.div>
        );
      })}
    </div>
  );
}
