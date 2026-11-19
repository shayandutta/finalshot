/** Our mark: a translucent film loop, generate -> check -> fix (SPEC_ADDENDUM_2 §2.1). Pure SVG. */
export function GlassLoop({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 200 120" className={className} aria-hidden>
      <defs>
        <linearGradient id="gl" x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stopColor="#d6f3ff" stopOpacity="0.9" />
          <stop offset="0.5" stopColor="#ffffff" stopOpacity="0.25" />
          <stop offset="1" stopColor="#8ec5ff" stopOpacity="0.7" />
        </linearGradient>
      </defs>
      <path d="M100 60 C 70 10, 20 10, 20 60 S 70 110, 100 60 S 180 10, 180 60 S 130 110, 100 60" fill="none" stroke="url(#gl)" strokeWidth="14" strokeLinecap="round" opacity="0.55" />
      <path d="M100 60 C 70 10, 20 10, 20 60 S 70 110, 100 60 S 180 10, 180 60 S 130 110, 100 60" fill="none" stroke="#fff" strokeOpacity="0.5" strokeWidth="1.2" strokeDasharray="3 7" />
    </svg>
  );
}
