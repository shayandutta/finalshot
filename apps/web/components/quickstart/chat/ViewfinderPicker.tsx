"use client";
/**
 * "What are you making?" as a row of stills seen through a viewfinder (an alternative to FilmStrip, 2026-11-25): each
 * preset shows a real frame of what it makes (finalshot's own films from /launch), the picked one framed by orange
 * viewfinder brackets (the /launch framing-guide motif), the others slightly muted. Motion: the brackets settle in once on
 * load, then slide to the frame you pick. Keyboard: arrows move between frames (a radio group). Reduced motion: no
 * movement. Swap back to FilmStrip in Composer.tsx with one line.
 */
import { motion, useReducedMotion } from "motion/react";
import { useRef } from "react";
import type { WorkflowId, WorkflowPreset } from "@frameloop/shared";

/** One still per preset: what that kind of film looks like (files served from /public/launch). */
const STILL: Record<string, string> = {
  cinematic: "/launch/desert-sh1.jpg",
  "ad-ugc": "/launch/ad-2.jpg",
  "ad-brand": "/launch/brand-2.jpg",
  transition: "/launch/film-4.jpg",
  social: "/launch/picks/U5.jpg",
};
const SNAP = [0.16, 1, 0.3, 1] as const;

/** The four orange corner brackets of a viewfinder, around whatever it is placed in. */
function Brackets() {
  const c = "absolute h-4 w-4 border-[#FF8A1F]";
  return (
    <span aria-hidden className="pointer-events-none absolute -inset-[7px]">
      <span className={`${c} left-0 top-0 rounded-tl-[6px] border-l-[2.5px] border-t-[2.5px]`} />
      <span className={`${c} right-0 top-0 rounded-tr-[6px] border-r-[2.5px] border-t-[2.5px]`} />
      <span className={`${c} bottom-0 left-0 rounded-bl-[6px] border-b-[2.5px] border-l-[2.5px]`} />
      <span className={`${c} bottom-0 right-0 rounded-br-[6px] border-b-[2.5px] border-r-[2.5px]`} />
    </span>
  );
}

export function ViewfinderPicker({ presets, value, onChange, className = "mb-5" }: { presets: WorkflowPreset[]; value: WorkflowId; onChange: (id: WorkflowId) => void; className?: string }) {
  const reduced = useReducedMotion();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (from: number, step: number) => {
    const next = (from + step + presets.length) % presets.length;
    onChange(presets[next]!.id);
    refs.current[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-label="What are you making?" className={`${className} grid grid-cols-2 gap-3 px-[7px] sm:grid-cols-3 lg:grid-cols-5`}>
      {presets.map((p, i) => {
        const on = p.id === value;
        return (
          <button
            key={p.id} ref={(el) => { refs.current[i] = el; }} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} title={p.blurb}
            onClick={() => onChange(p.id)}
            onKeyDown={(e) => { if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); move(i, 1); } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); move(i, -1); } }}
            className="group relative aspect-[4/3] rounded-[10px] text-left outline-offset-[10px]"
          >
            <span className="absolute inset-0 overflow-hidden rounded-[10px] bg-[#141210]">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={STILL[p.id] ?? STILL.cinematic} alt="" className={`h-full w-full object-cover transition-[filter,transform] duration-300 ${on ? "" : "saturate-[0.55] brightness-[0.82] group-hover:saturate-100 group-hover:brightness-100"}`} />
              <span aria-hidden className="absolute inset-x-0 bottom-0 h-[62%] bg-gradient-to-t from-black/80 via-black/35 to-transparent" />
              <span className="absolute inset-x-0 bottom-0 px-3 pb-2.5">
                <span className="block truncate text-[14px] font-semibold leading-tight text-white">{p.label}</span>
                <span className="mt-0.5 block truncate text-[12px] text-white/75">{p.tagline}</span>
              </span>
            </span>
            {on && (
              <motion.span layoutId="viewfinder" className="absolute inset-0"
                initial={reduced ? false : { scale: 1.12, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}
                transition={reduced ? { duration: 0 } : { duration: 0.55, ease: SNAP, layout: { type: "spring", stiffness: 480, damping: 38 } }}>
                <Brackets />
              </motion.span>
            )}
          </button>
        );
      })}
    </div>
  );
}
