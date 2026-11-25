import type { WorkflowPreset } from "./types";

/** Part 8 social format: vertical, a 2 s hook, at most 35 s. */
export const social: WorkflowPreset = {
  id: "social",
  label: "Social clip",
  tagline: "Vertical, for the feed",
  blurb: "A vertical clip for the feed: a hook in 2 seconds, fast cuts, on-screen text.",
  medium: "photo",
  aspects: ["9:16"],
  maxSec: 35, // SOCIAL_MAX_SEC (a literal: shotSpec imports the registry, so no value import back; a test keeps them equal)
  planStyle: "social",
  looks: [],
  plannerBlocks: ["social"],
  checks: ["social"],
  frameChecks: ["identity"],
  render: { engine: "veo-fast", bestOf: 1, heroTier: "fast", bridges: "none" },
  finishing: ["grade", "music", "captions"],
  costCapUsd: 6,
  capRefSec: 35,
};
