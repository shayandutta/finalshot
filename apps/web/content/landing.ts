import { LandingSchema, type Landing, type MediaSlotData } from "@frameloop/shared";

/**
 * All landing copy + media slot ids. Validated with the CMS schema at build
 * time; the CMS replaces this file later without UI changes.
 * Our own words. No testimonials, stats or "live" claims.
 */
const slot = (slot: string, kind: MediaSlotData["kind"], ratio: MediaSlotData["ratio"], alt: string): MediaSlotData => ({ slot, kind, ratio, alt });

export const landing: Landing = LandingSchema.parse({
  nav: { wordmark: "frameloop", links: [{ label: "Showcase", href: "#showcase" }], cta: { label: "Open Studio", href: "/studio" } },
  hero: { media: slot("hero.background", "video", "21/9", "A film made with frameloop"), headline: ["Every shot,", "*checked.*"], scrollLabel: "Scroll to the next section" },
  rotator: { before: "Make your", words: ["wildest", "quietest", "longest", "first"], after: "film" },
  quote: {
    line: "“The lamp has been dark for nine years. Tonight, Mara climbs the cliff to light it.”",
    attribution: "Opening line of a sample script",
    media: slot("quote.media", "video", "4/5", "A scene generated from the sample script"),
  },
  threeWays: {
    headline: ["Three ways *in*"],
    tabs: [
      { id: "canvas", label: "Canvas", lead: "Full control:", body: "Wire characters, locations and shots yourself. Every node keeps its references, and an edit only redoes what depends on it." },
      { id: "quickstart", label: "Quickstart", lead: "From a sentence:", body: "Paste a script. It becomes characters, locations and a storyboard you can edit before anything is generated." },
      { id: "check", label: "Check & Fix", lead: "Nothing slips through:", body: "Every finished shot is compared with its character sheet. Drifted shots are rewritten and redone; the rest are left alone." },
    ],
    samplePrompt: "a lighthouse keeper's last night, in four shots",
  },
  showcase: {
    headline: ["Made with *frameloop.*"],
    tiles: ["The Last Lighthouse", "Salt and Static", "Night Ferry", "The Orchard Map", "Glasshouse", "Second Signal"].map((title, i) => ({
      title,
      media: slot(`showcase.${i + 1}`, "video", "16/9", `${title}, a short film`),
    })),
  },
  steps: {
    headline: ["From a sentence", "to a *film*"],
    sub: "Every step stays connected. Change something upstream and only what depends on it is redone.",
    items: [
      { title: "Create characters", body: "Each character gets a reference sheet: front, side and back. It travels with them into every shot.", prompt: "Mara, thirties, short black hair, yellow oilskin coat", media: [slot("steps.1.sheet", "image", "16/9", "Character sheet"), slot("steps.1.prop", "image", "1/1", "Prop sheet"), slot("steps.1.shot", "image", "4/3", "A shot using the character")] },
      { title: "Build locations", body: "Places get their own reference, so the same cliff and the same lamp come back every time.", prompt: "a cliff at dusk, white lighthouse with a red band", media: [slot("steps.2.wide", "image", "21/9", "Wide location reference"), slot("steps.2.pano", "image", "1/1", "Panorama detail")] },
      { title: "Generate shots", body: "Keyframes inherit both references, then each one is animated into a short clip.", prompt: "close: she looks up at the dark lamp", media: [slot("steps.3.a", "image", "16/9", "Shot one"), slot("steps.3.b", "image", "4/3", "Shot two"), slot("steps.3.c", "image", "1/1", "Shot three"), slot("steps.3.d", "image", "16/9", "Shot four")] },
      { title: "Check every shot", body: "Two frames of every shot are compared with the character sheet. Green, amber or red, with the reason.", prompt: "is the coat still yellow?", media: [slot("steps.4.sheet", "image", "3/4", "Character sheet used for the check"), slot("steps.4.f1", "image", "16/9", "Checked frame one"), slot("steps.4.f2", "image", "16/9", "Checked frame two")] },
      { title: "Assemble the film", body: "Shots are joined in order. Open the canvas any time to see how every frame was made.", prompt: "assemble, in story order", media: [slot("steps.5.canvas", "image", "21/9", "The canvas graph behind the film")] },
    ],
  },
  live: {
    headline: ["Watch one being *made.*"],
    stages: ["Script", "Shots", "Characters", "Keyframes", "Video", "Check", "Film"],
    emptyNote: "No run yet. When a showcase film is being made, its steps appear here as they happen.",
  },
  xray: {
    media: slot("xray.background", "image", "21/9", "A still from a finished film"),
    caption: "Press X, or keep scrolling, to see what's under the glass.",
    nodes: [
      { name: "DAG", note: "content hashes · only stale nodes rerun" },
      { name: "Queue", note: "outbox → BullMQ · idempotent" },
      { name: "Adapters", note: "Cloudflare images · Kaggle video" },
      { name: "Checker", note: "frames vs sheet · cached verdicts" },
      { name: "Film", note: "normalised · joined in order" },
    ],
  },
  closing: { media: slot("closing.background", "video", "21/9", "Closing footage"), headline: ["Start with a", "*sentence.*"], cta: { label: "Open the studio", href: "/studio" } },
  footer: { links: [{ label: "Showcase", href: "#showcase" }, { label: "Studio", href: "/studio" }, { label: "GitHub", href: "https://github.com/shayandutta/nosokeyframe" }] },
});
