import { z } from "zod";

/**
 * CMS section schemas (SPEC_ADDENDUM_2 §3.2 + VISUAL_PASS). The landing page
 * content file is validated with these today; the CMS will store the same
 * shapes later, so the UI never changes when content moves to the CMS.
 */
export const MediaSlotSchema = z.object({
  slot: z.string().min(1), // stable id, e.g. "hero.background"
  kind: z.enum(["video", "image"]),
  ratio: z.enum(["16/9", "21/9", "1/1", "4/5", "4/3", "3/4"]),
  alt: z.string().min(1), // required, also for placeholders
  src: z.string().optional(), // filled by the CMS later
  poster: z.string().optional(),
});
export type MediaSlotData = z.infer<typeof MediaSlotSchema>;

const Link = z.object({ label: z.string(), href: z.string() });
/** A headline with one word set in Instrument Serif italic: "Every shot, *checked.*" */
const Headline = z.array(z.string()).min(1); // lines; *word* = accent word

export const LandingSchema = z.object({
  nav: z.object({ wordmark: z.string(), links: z.array(Link), cta: Link }),
  hero: z.object({ media: MediaSlotSchema, headline: Headline, scrollLabel: z.string() }),
  rotator: z.object({ before: z.string(), words: z.array(z.string()).min(2), after: z.string() }),
  quote: z.object({ line: z.string(), attribution: z.string(), media: MediaSlotSchema }),
  threeWays: z.object({
    headline: Headline,
    tabs: z.array(z.object({ id: z.enum(["canvas", "quickstart", "check"]), label: z.string(), lead: z.string(), body: z.string() })).length(3),
    samplePrompt: z.string(),
  }),
  showcase: z.object({ headline: Headline, tiles: z.array(z.object({ title: z.string(), media: MediaSlotSchema })) }),
  steps: z.object({
    headline: Headline,
    sub: z.string(),
    items: z.array(z.object({ title: z.string(), body: z.string(), prompt: z.string(), media: z.array(MediaSlotSchema).min(1).max(4) })),
  }),
  live: z.object({ headline: Headline, stages: z.array(z.string()), emptyNote: z.string() }),
  xray: z.object({ media: MediaSlotSchema, caption: z.string(), nodes: z.array(z.object({ name: z.string(), note: z.string() })) }),
  closing: z.object({ media: MediaSlotSchema, headline: Headline, cta: Link }),
  footer: z.object({ links: z.array(Link) }),
});
export type Landing = z.infer<typeof LandingSchema>;
