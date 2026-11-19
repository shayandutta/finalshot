/** Our mark: a frosted glass ring with a conic-gradient rim and a bright top edge. */
export function GlassRing({ size = 28, className = "" }: { size?: number; className?: string }) {
  const rim = Math.max(2, Math.round(size * 0.14));
  const mask = `radial-gradient(farthest-side, transparent calc(100% - ${rim}px), #000 calc(100% - ${rim}px))`;
  return (
    <span
      aria-hidden
      className={`relative inline-block shrink-0 rounded-full ${className}`}
      style={{
        width: size,
        height: size,
        background: "conic-gradient(from 210deg, rgb(255 255 255 / 0.85), rgb(255 255 255 / 0.15), rgb(200 230 255 / 0.6), rgb(255 255 255 / 0.1), rgb(255 255 255 / 0.85))",
        WebkitMask: mask,
        mask,
      }}
    />
  );
}
