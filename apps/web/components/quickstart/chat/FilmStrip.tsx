"use client";
/**
 * "What are you making?" as a strip of film (WORKFLOWS_PLAN §5, redesigned 2026-11-25): a dark celluloid band with
 * sprocket holes on the light page, one frame per preset, the picked frame lit like an exposure. The page's one bold
 * element. Motion: the strip advances in once on load (film through a gate); after that only the light moves, to the
 * frame you pick. Keyboard: arrow keys move between frames (a radio group). Reduced motion: no movement at all.
 */
import { motion, useReducedMotion } from "motion/react";
import { useRef } from "react";
import type { WorkflowPreset, WorkflowId } from "@frameloop/shared";

const TRANSPORT = [0.16, 1, 0.3, 1] as const; // a film transport: fast start, settles into the gate

/** A row of sprocket holes (decorative). */
function Sprockets() {
  return <div aria-hidden className="h-[7px] mx-3 rounded-[2px] bg-[repeating-linear-gradient(90deg,#3b3631_0_12px,transparent_12px_24px)]" />;
}

export function FilmStrip({ presets, value, onChange }: { presets: WorkflowPreset[]; value: WorkflowId; onChange: (id: WorkflowId) => void }) {
  const reduced = useReducedMotion();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (from: number, step: number) => {
    const next = (from + step + presets.length) % presets.length;
    onChange(presets[next]!.id);
    refs.current[next]?.focus();
  };
  return (
    <motion.div
      role="radiogroup" aria-label="What are you making?"
      initial={reduced ? false : { x: 56, opacity: 0 }} animate={{ x: 0, opacity: 1 }} transition={{ duration: 0.9, ease: TRANSPORT, delay: 0.1 }}
      className="mb-4 rounded-[14px] bg-[#141210] py-2 text-[#FFFCF8] shadow-[0_20px_44px_-28px_rgba(20,18,16,0.75)]"
    >
      <Sprockets />
      <div className="grid grid-cols-2 gap-[3px] px-2 py-2 sm:grid-cols-3 lg:grid-cols-5">
        {presets.map((p, i) => {
          const on = p.id === value;
          return (
            <button
              key={p.id} ref={(el) => { refs.current[i] = el; }} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} title={p.blurb}
              onClick={() => onChange(p.id)}
              onKeyDown={(e) => { if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); move(i, 1); } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); move(i, -1); } }}
              className="relative isolate rounded-[6px] bg-[#221f1c] px-3.5 py-3 text-left outline-offset-2 focus-visible:outline-2 focus-visible:outline-[#FF8A1F]"
            >
              {on && <motion.span layoutId="filmstrip-light" aria-hidden className="absolute inset-0 -z-10 rounded-[6px] bg-[#FF8A1F]" transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 40 }} />}
              <span className={`block truncate text-[14px] font-semibold leading-tight ${on ? "text-[#141210]" : "text-[#FFFCF8]"}`}>{p.label}</span>
              <span className={`mt-1 block truncate text-[12px] ${on ? "text-[#141210]/75" : "text-[#FFFCF8]/55"}`}>{p.tagline}</span>
            </button>
          );
        })}
      </div>
      <Sprockets />
    </motion.div>
  );
}
