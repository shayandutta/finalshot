/**
 * Workflow presets (docs/WORKFLOWS_PLAN.md §3): what the user is making. A preset CONFIGURES the one shared pipeline
 * (plan -> keyframes -> checks -> video -> assembly); it never forks it. Data only: no prompt text lives here (the
 * planner blocks are ids the planner prompt resolves), so the registry is cheap to read anywhere (web, api, worker).
 */
import type { PlanStyle } from "../shotSpec";
import type { LookPreset } from "../shortPrompt";

/** Phase 8 adds "cgi-product" (docs/WORKFLOWS_PLAN.md §6); it has no preset until then. */
export const WORKFLOW_IDS = ["cinematic", "ad-ugc", "ad-brand", "transition", "social", "action"] as const;
export type WorkflowId = (typeof WORKFLOW_IDS)[number];

/** The prompt blocks appended to the shot-list prompt's STYLE section (packages/llm/src/prompts/shotlist.ts). */
export type PlannerBlockId = "calm_wide" | "social" | "ad" | "transition" | "action";

/** Plan checks run in the planner's repair loop (and wherever checkShotList runs). */
export type CheckId = "calmWide" | "social" | "ad" | "transition" | "action";

/**
 * Keyframe gate checks. identity / productLabel / anchorLock exist today (face_check, E2 label reader, the portal
 * film's anchor lock); crowdSanity / trafficSide / signageText are Phase 6 (judge prompts in packages/llm).
 */
export type FrameCheckId = "identity" | "productLabel" | "anchorLock" | "crowdSanity" | "trafficSide" | "signageText";

export type RenderEngine = "wan" | "veo-fast" | "veo-full";
export type HeroTier = "fast" | "full" | "full1080";
export type BridgeMode = "none" | "veo-flf" | "wan-flf";
export type FinishingStep = "grade" | "music" | "sfx" | "packshot" | "logo" | "variants" | "c2pa" | "captions";
export type PresetAspect = "16:9" | "9:16" | "1:1" | "4:3" | "2.39:1";

export interface RenderDefaults {
  /** the engine for every shot video */
  engine: RenderEngine;
  /** the film's ONE hero close-up, when it differs from `engine` */
  heroEngine?: "veo-fast" | "veo-full";
  /** takes for the hero + big-move shots (B4 best-of-2) */
  bestOf: 1 | 2;
  /** which Veo the hero uses (B5) */
  heroTier: HeroTier;
  /** first + last-frame bridges for morph / world_swap transitions */
  bridges: BridgeMode;
  /** the Veo tier of a bridge clip (WORKFLOWS_PLAN §1a: the transition film's switch on full Veo); default fast */
  bridgeTier?: HeroTier;
}

export interface WorkflowPreset {
  id: WorkflowId;
  /** UI name, e.g. "Short film" */
  label: string;
  /** the card's line in the picker: 3-5 words */
  tagline: string;
  /** the longer description (the card's tooltip) */
  blurb: string;
  /** "cgi" turns off the "no CGI look" keyframe line and accepts 3d_render in checks (Phase 8) */
  medium: "photo" | "cgi";
  aspects: PresetAspect[];
  maxSec: number;
  /** the planner style a plan made with this preset carries (ShotList.style); the old `style` field maps back here */
  planStyle: PlanStyle;
  /** other plan styles this preset accepts (the cinematic preset's "calm wide" pacing) */
  planStyles?: PlanStyle[];
  /** allowed looks (LOOK_PRESETS keys); first = the default. [] = the look is picked per shot from the light (lookFor) */
  looks: LookPreset[];
  plannerBlocks: PlannerBlockId[];
  /** encouraged shot recipes (planner hints), e.g. "world_switch", "establishing_crowd" */
  shotTypes?: string[];
  checks: CheckId[];
  frameChecks: FrameCheckId[];
  render: RenderDefaults;
  finishing: FinishingStep[];
  /**
   * A run whose estimate is above the cap is refused. The cap = the expected estimate + 30% headroom for a film of
   * capRefSec seconds, scaled linearly with the film's length (capFor in index.ts). NOT MEASURED: set from the plan's
   * §7 rates; restate from the ledger after the first paid runs.
   */
  costCapUsd: number;
  capRefSec: number;
  /** library items the preset expects (UI hints, never hard blocks) */
  needs?: ("actor" | "product" | "logo")[];
}

/** Planner blocks + checks that a non-default plan style adds on top of its preset (cinematic + calm wide). */
export const STYLE_EXTRAS: Partial<Record<PlanStyle, { plannerBlocks: PlannerBlockId[]; checks: CheckId[] }>> = {
  calm_wide: { plannerBlocks: ["calm_wide"], checks: ["calmWide"] },
};
