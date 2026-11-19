/**
 * Landing page copy. Shaped like the CMS sections (SPEC_ADDENDUM_2 §3.2) so
 * Milestones 12-14 can replace this file with published CMS data.
 * Rule: no testimonials, logos or numbers that did not come from our own runs.
 */
export const landing = {
  hero: {
    kicker: "frameloop",
    headline: ["Every shot,", "checked."], // second line set in Instrument Serif italic
    sub: "An AI film studio that looks at its own work. Each shot is compared with its character sheet, flagged if it drifts, and fixed before it reaches your film.",
    primary: { label: "Start a film", href: "/studio" },
    secondary: { label: "See the loop", href: "#loop" },
  },
  loop: {
    title: "Generate. Check. Fix.",
    panes: [
      { step: "Generate", body: "Characters, locations and keyframes are made first, then every shot is animated from its keyframe." },
      { step: "Check", body: "A vision model compares two frames of each shot with the character sheet: face, outfit, setting. Green, amber or red, with the reason." },
      { step: "Fix", body: "Red shots get a rewritten prompt and are regenerated, after you see the cost. Green shots are never touched. Two tries, then it asks you." },
    ],
  },
  howItWorks: {
    title: "From a sentence to a film",
    slides: [
      { label: "Characters", body: "Each character gets a reference sheet: front, side and back, kept for every shot." },
      { label: "Locations", body: "Places get their own reference image, so the lighthouse stays the same lighthouse." },
      { label: "Shots", body: "Keyframes inherit both references; short clips are animated from them on a free GPU." },
      { label: "Film", body: "Shots are normalised and joined in order. Edit anything upstream and only what depends on it is redone." },
    ],
  },
  underTheGlass: {
    title: "Under the glass",
    body: "For the curious: the whole pipeline is a graph, and nothing is regenerated unless its inputs changed.",
    parts: [
      { name: "DAG", note: "content hashes; edit one node, only its descendants go stale" },
      { name: "Queue", note: "transactional outbox into BullMQ; idempotent, retried, swept" },
      { name: "Adapters", note: "Cloudflare images, Kaggle video, swappable behind one interface" },
      { name: "Checker", note: "frames + references to a vision model; cached verdicts" },
    ],
  },
  cta: { line: "Start with a sentence.", button: { label: "Open the studio", href: "/studio" } },
} as const;
