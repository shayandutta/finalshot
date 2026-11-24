"use client";
import { motion, useReducedMotion, useTransform, type MotionValue } from "motion/react";
import { useId } from "react";

/**
 * The farsight mark: an eye at sunrise. Five rays rise over a curved lid, with the pupil beneath it ("sight", and the
 * light it is looking toward). Round-ended strokes on a 100-unit grid.
 */
const SW = 11; // stroke width
const RAYS = [
  [50, 8, 50, 38],
  [19, 19, 37, 37],
  [81, 19, 63, 37],
  [8, 50, 30, 50],
  [70, 50, 92, 50],
] as const;
const LID = "M22,74 Q50,52 78,74";
const PUPIL = { cx: 50, cy: 77, r: 8.5 };

function Shapes({ paint }: { paint: string }) {
  return (
    <>
      {RAYS.map(([x1, y1, x2, y2]) => <line key={`${x1}${y1}`} x1={x1} y1={y1} x2={x2} y2={y2} stroke={paint} strokeWidth={SW} strokeLinecap="round" />)}
      <path d={LID} stroke={paint} strokeWidth={SW} strokeLinecap="round" fill="none" />
      <circle {...PUPIL} fill={paint} />
    </>
  );
}

function Grad({ id }: { id: string }) {
  return (
    <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="10" y1="5" x2="90" y2="95">
      <stop offset="0" stopColor="#FFB547" />
      <stop offset="1" stopColor="#F2600C" />
    </linearGradient>
  );
}

/** The complete mark. */
export function Burst({ className, title }: { className?: string; title?: string }) {
  const id = useId();
  return (
    <svg className={className} viewBox="0 0 100 100" role={title ? "img" : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      <defs><Grad id={id} /></defs>
      <Shapes paint={`url(#${id})`} />
    </svg>
  );
}

/**
 * The mark on its drafting grid, spinning and filling from 0% to 100% with `progress` (0..1, e.g. a section's scroll
 * progress): the outline sits in grey, the orange rises from the bottom, and the whole mark turns one full circle.
 */
export function BurstFill({ progress, className }: { progress: MotionValue<number>; className?: string }) {
  const id = useId();
  const reduced = useReducedMotion();
  const fillY = useTransform(progress, [0, 1], [104, -4]);
  const fillH = useTransform(progress, [0, 1], [0, 108]);
  const rotate = useTransform(progress, [0, 1], [reduced ? 0 : -180, 0]);
  const pct = useTransform(progress, (p) => `${Math.round(Math.min(1, Math.max(0, p)) * 100)}%`);
  const g = { stroke: "#141210", strokeOpacity: 0.15, strokeWidth: 0.35, fill: "none" } as const;
  return (
    <div className={`relative ${className ?? ""}`}>
      <svg viewBox="-6 -6 112 112" className="h-full w-full" aria-hidden>
        <defs>
          <Grad id={`${id}g`} />
          <clipPath id={`${id}c`}><motion.rect x="-10" width="120" style={{ y: fillY, height: fillH }} /></clipPath>
        </defs>
        {/* drafting grid (stays still) */}
        <rect x="2" y="2" width="96" height="96" {...g} />
        <circle cx="50" cy="50" r="46" {...g} />
        <circle cx="50" cy="50" r="30" {...g} />
        <line x1="-6" y1="50" x2="106" y2="50" {...g} />
        <line x1="50" y1="-6" x2="50" y2="106" {...g} />
        <line x1="2" y1="2" x2="98" y2="98" {...g} />
        <line x1="98" y1="2" x2="2" y2="98" {...g} />
        {/* the mark turns while it fills */}
        <motion.g style={{ rotate, originX: "50px", originY: "50px" }}>
          <Shapes paint="rgba(20,18,16,0.09)" />
          <g clipPath={`url(#${id}c)`}><Shapes paint={`url(#${id}g)`} /></g>
        </motion.g>
      </svg>
      <motion.span className="absolute -bottom-1 left-1/2 -translate-x-1/2 text-[12px] tabular-nums text-[#57534E]">{pct}</motion.span>
    </div>
  );
}

/** Mark + name. The name is set in Outfit. */
export function BurstLockup({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <Burst className="h-8 w-8 shrink-0" />
      <span className="font-[family-name:var(--display)] text-[25px] font-medium leading-none tracking-[-0.02em]">farsight</span>
    </span>
  );
}
