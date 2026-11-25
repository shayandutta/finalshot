import type { WorkflowPreset } from "./types";

/** Today's default film path (no style, or the "calm wide" pacing). */
export const cinematic: WorkflowPreset = {
  id: "cinematic",
  label: "Short film",
  tagline: "From an idea or script",
  blurb: "A short film from an idea or your script: real places, real light, one story.",
  medium: "photo",
  aspects: ["16:9", "9:16", "1:1", "4:3", "2.39:1"],
  maxSec: 60,
  planStyle: "default",
  planStyles: ["calm_wide"],
  looks: [], // picked per shot from the place's light (lookFor)
  plannerBlocks: [],
  checks: [],
  frameChecks: ["identity", "anchorLock"],
  render: { engine: "wan", heroEngine: "veo-fast", bestOf: 1, heroTier: "fast", bridges: "none" },
  finishing: ["grade", "music"],
  costCapUsd: 4.5,
  capRefSec: 30,
};
