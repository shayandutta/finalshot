import type { WorkflowPreset } from "./types";

/** E3 social ad, phone look (UGC). */
export const adUgc: WorkflowPreset = {
  id: "ad-ugc",
  label: "Social ad",
  tagline: "Phone-real product ad",
  blurb: "A phone-real ad for your product: hook in 3 seconds, packshot at the end.",
  medium: "photo",
  aspects: ["9:16", "1:1", "16:9"],
  maxSec: 60,
  planStyle: "ad",
  looks: ["ugc-phone"],
  plannerBlocks: ["ad"],
  checks: ["ad"],
  frameChecks: ["identity", "productLabel"],
  render: { engine: "veo-fast", bestOf: 1, heroTier: "fast", bridges: "none" },
  finishing: ["grade", "music", "packshot", "logo", "variants", "c2pa"],
  costCapUsd: 7,
  capRefSec: 30,
  needs: ["product", "logo"],
};
