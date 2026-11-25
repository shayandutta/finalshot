import { SOCIAL_MAX_SEC } from "../shotSpec";
import type { WorkflowPreset } from "./types";

/** Part 8 social format: vertical, a 2 s hook, at most 35 s. */
export const social: WorkflowPreset = {
  id: "social",
  label: "Social clip",
  blurb: "A vertical clip for the feed: a hook in 2 seconds, fast cuts, on-screen text.",
  medium: "photo",
  aspects: ["9:16"],
  maxSec: SOCIAL_MAX_SEC,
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
