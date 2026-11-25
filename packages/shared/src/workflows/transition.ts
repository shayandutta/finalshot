import type { WorkflowPreset } from "./types";

/**
 * "Room to anywhere" (docs/WORKFLOWS_PLAN.md §1b, §4): a real person in an ordinary place (world A), one clean switch,
 * then a big vivid real place (world B) with the same person. Tokyo is the first place pack; any place works.
 * Default switch = snap_flash (edit-side, $0, most reliable: §8 decision 1, recommendation); world_swap + the Veo
 * first+last-frame bridge is the option (bridges: veo-flf, only made when the plan picks world_swap).
 */
export const transition: WorkflowPreset = {
  id: "transition",
  label: "Room to anywhere",
  tagline: "You, then anywhere",
  blurb: "You in an ordinary room, then one clean switch to anywhere in the world: same face, real streets.",
  medium: "photo",
  aspects: ["9:16", "16:9"],
  maxSec: 30,
  planStyle: "transition",
  looks: [],
  plannerBlocks: ["transition"],
  shotTypes: ["room_establishing", "talking_to_phone", "world_switch", "reveal_wide", "life_around", "detail_insert", "hero_close"],
  checks: ["transition"],
  frameChecks: ["identity", "anchorLock", "crowdSanity", "trafficSide", "signageText"],
  render: { engine: "veo-fast", bestOf: 1, heroTier: "fast", bridges: "veo-flf", bridgeTier: "full" },
  finishing: ["grade", "music", "sfx"],
  // §6 Phase 7: ~$6 for the 15 s film (plan, ~8 keyframes with redraws, a 4 s Veo bridge, ~6 Veo Fast clips, checks) + 30%
  costCapUsd: 7.8,
  capRefSec: 15,
  needs: ["actor"],
};
