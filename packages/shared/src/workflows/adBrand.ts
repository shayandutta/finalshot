import type { WorkflowPreset } from "./types";

/** E3 brand film ad (the looks the owner's blind ratings backed: overcast, teal-orange, practical dusk). */
export const adBrand: WorkflowPreset = {
  id: "ad-brand",
  label: "Brand film",
  tagline: "Cinematic brand ad",
  blurb: "A cinematic brand ad: composed frames, real people, your product and logo.",
  medium: "photo",
  aspects: ["16:9", "9:16", "1:1", "4:3", "2.39:1"],
  maxSec: 60,
  planStyle: "ad",
  looks: ["brand-overcast", "brand-teal-orange", "brand-practical-dusk"],
  plannerBlocks: ["ad"],
  checks: ["ad"],
  frameChecks: ["identity", "productLabel"],
  render: { engine: "veo-fast", heroEngine: "veo-full", bestOf: 1, heroTier: "full", bridges: "none" },
  finishing: ["grade", "music", "packshot", "logo", "variants", "c2pa"],
  costCapUsd: 8,
  capRefSec: 30,
  needs: ["product", "logo"],
};
