import type { WorkflowPreset } from "./types";

/**
 * Action (docs/research/ACTION_MOTION_RESEARCH.md items 7 + 8): fights, stunts and physical comedy built from single-beat
 * shots (attack -> impact -> reaction, one strike per clip), planned contact (spec.contact) for the editor's contact cuts
 * and hit sound, and fast-action prompt wording on the fast / contact shots only. The render route is the
 * short film's (Wan, the hero on Veo Fast); cap NOT MEASURED (the short film's: the same route and shot count).
 */
export const action: WorkflowPreset = {
  id: "action",
  label: "Action",
  tagline: "Fights, stunts, chases",
  blurb: "A fight, stunt or chase built hit by hit: attack, impact, reaction, fast cuts.",
  medium: "photo",
  aspects: ["16:9", "9:16", "1:1"],
  maxSec: 60,
  planStyle: "action",
  looks: [], // picked per shot from the place's light (lookFor)
  plannerBlocks: ["action"],
  shotTypes: ["establishing_wide", "attack", "impact", "double_hit", "reaction", "reset"],
  checks: ["action"],
  frameChecks: ["identity", "anchorLock"],
  render: { engine: "wan", heroEngine: "veo-fast", bestOf: 1, heroTier: "fast", bridges: "none" },
  finishing: ["grade", "music", "sfx"],
  costCapUsd: 4.5,
  capRefSec: 30,
};
