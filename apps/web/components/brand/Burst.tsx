"use client";
import { motion, useReducedMotion, useTransform, type MotionValue } from "motion/react";
import { useId } from "react";

/**
 * The finalshot mark: eight petals around a hollow centre. The five upper petals are long (the rays of the old eye),
 * the three lower ones shorter (where its lid and pupil were), so it still reads as an eye at sunrise.
 * Each petal is narrow at the centre and round at its tip.
 */
const HOLLOW = 15;
/** angle (0 = right, -90 = up), tip radius, half-width */
const PETALS = [
  [-90, 46, 7.5], [-135, 42, 7], [-45, 42, 7], [180, 44, 7], [0, 44, 7],
  [135, 34, 6.5], [45, 34, 6.5], [90, 36, 7],
] as const;
const petal = (r1: number, w: number) => {
  const r0 = HOLLOW, L = r1 - r0;
  return `M${r0},0 C${r0 + L * 0.38},${-w} ${r1},${-w * 0.95} ${r1},0 C${r1},${w * 0.95} ${r0 + L * 0.38},${w} ${r0},0 Z`;
};

function Shapes({ paint }: { paint: string }) {
  return (
    <>
      {PETALS.map(([a, r, w]) => <path key={a} transform={`translate(50 50) rotate(${a})`} d={petal(r, w)} fill={paint} />)}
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

/** Clockwise from the top: the order the petals fill in. */
const FILL_ORDER = [-90, -45, 0, 45, 90, 135, 180, -135];

/** One petal growing from the hollow centre out to its tip while `progress` crosses [from, to]. */
function FillPetal({ progress, from, to, a, r, w, paint }: { progress: MotionValue<number>; from: number; to: number; a: number; r: number; w: number; paint: string }) {
  const k = useTransform(progress, [from, to], [0, 1], { clamp: true });
  const opacity = useTransform(k, [0, 0.15, 1], [0, 1, 1]);
  return (
    <g transform={`translate(50 50) rotate(${a})`}>
      <motion.path d={petal(r, w)} fill={paint} style={{ scaleX: k, scaleY: k, opacity, originX: 0, originY: 0.5 }} />
    </g>
  );
}

/**
 * The mark on its drafting grid, filling petal by petal (clockwise from the top) and turning one full circle as
 * `progress` goes 0 -> 1 (e.g. a section's scroll progress). Unfilled petals stay as grey outlines.
 */
export function BurstFill({ progress, className }: { progress: MotionValue<number>; className?: string }) {
  const id = useId();
  const reduced = useReducedMotion();
  const rotate = useTransform(progress, [0, 1], [reduced ? 0 : -180, 0]);
  const g = { stroke: "#141210", strokeOpacity: 0.15, strokeWidth: 0.35, fill: "none" } as const;
  const n = FILL_ORDER.length;
  return (
    <svg viewBox="-6 -6 112 112" className={className} aria-hidden>
      <defs><Grad id={`${id}g`} /></defs>
      {/* drafting grid (stays still) */}
      <rect x="2" y="2" width="96" height="96" {...g} />
      <circle cx="50" cy="50" r="46" {...g} />
      <circle cx="50" cy="50" r={HOLLOW} {...g} />
      <line x1="-6" y1="50" x2="106" y2="50" {...g} />
      <line x1="50" y1="-6" x2="50" y2="106" {...g} />
      <line x1="2" y1="2" x2="98" y2="98" {...g} />
      <line x1="98" y1="2" x2="2" y2="98" {...g} />
      <motion.g style={{ rotate, originX: "50px", originY: "50px", transformBox: "view-box" }}>
        <Shapes paint="rgba(20,18,16,0.09)" />
        {FILL_ORDER.map((a, i) => {
          const [, r, w] = PETALS.find((p) => p[0] === a)!;
          return <FillPetal key={a} progress={progress} from={(i / n) * 0.96} to={((i + 1) / n) * 0.96} a={a} r={r} w={w} paint={`url(#${id}g)`} />;
        })}
      </motion.g>
    </svg>
  );
}

/** Mark + name. The name is set in Outfit. */
export function BurstLockup({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <Burst className="h-8 w-8 shrink-0" />
      <span className="font-[family-name:var(--display)] text-[25px] font-medium leading-none tracking-[-0.02em]">finalshot</span>
    </span>
  );
}
