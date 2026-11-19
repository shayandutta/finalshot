/**
 * Feature flags (QUICKSTART_MASTERPLAN: Quickstart only; Canvas, Playground and Templates
 * stay hidden). Build-time env, off by default: set NEXT_PUBLIC_FEATURE_CANVAS=1 to turn
 * the Canvas (and its "Fix drifted shots") back on.
 */
const on = (v: string | undefined) => v === "1" || v === "true";

export const FLAGS = {
  canvas: on(process.env.NEXT_PUBLIC_FEATURE_CANVAS),
  templates: on(process.env.NEXT_PUBLIC_FEATURE_TEMPLATES),
} as const;
