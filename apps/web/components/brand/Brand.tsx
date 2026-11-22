// Copied from brand/ (the brand source, from the waitlist landing page). Keep in sync by hand.
import { useId } from "react";
import { Wordmark } from "./Wordmark";

export const ALMOND = "M50,22 A41.31,41.31 0 0 1 50,96 A41.31,41.31 0 0 1 50,22 Z";
export const PUPIL = "44.73,49.87 44.73,68.13 60.54,59.00";

/** The third-eye mark: gradient eye, play-button pupil, bindu above. */
export function Mark({ className }: { className?: string }) {
  const id = useId();
  return (
    <svg className={className} viewBox="22 0 56 100" aria-hidden="true">
      <defs>
        <linearGradient id={`${id}g`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#FF9933" />
          <stop offset="1" stopColor="#FF2E63" />
        </linearGradient>
        <mask id={`${id}m`}>
          <rect x="0" y="0" width="100" height="100" fill="#fff" />
          <polygon points={PUPIL} fill="#000" stroke="#000" strokeWidth="3.2" strokeLinejoin="round" />
        </mask>
      </defs>
      <path d={ALMOND} fill={`url(#${id}g)`} mask={`url(#${id}m)`} />
      <circle cx="50" cy="9" r="6.5" fill="#F2EEE6" />
    </svg>
  );
}

export function Lockup({ className }: { className?: string }) {
  return (
    <span className={`lockup ${className ?? ""}`}>
      <Mark className="lockup-mark" />
      <Wordmark className="lockup-word" />
    </span>
  );
}
