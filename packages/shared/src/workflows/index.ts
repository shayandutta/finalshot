/**
 * The workflow preset registry (docs/WORKFLOWS_PLAN.md §3). Every existing style is a preset; old sessions and plans
 * (which only carry `style` + `adLook`) map onto one with workflowFor(). All pure.
 */
import type { PlanStyle } from "../shotSpec";
import type { LookPreset } from "../shortPrompt";
import { action } from "./action";
import { adBrand } from "./adBrand";
import { adUgc } from "./adUgc";
import { cinematic } from "./cinematic";
import { social } from "./social";
import { transition } from "./transition";
import { STYLE_EXTRAS, WORKFLOW_IDS, type CheckId, type PlannerBlockId, type WorkflowId, type WorkflowPreset } from "./types";

export * from "./types";

export const WORKFLOWS: Record<WorkflowId, WorkflowPreset> = {
  cinematic,
  "ad-ugc": adUgc,
  "ad-brand": adBrand,
  social,
  transition,
  action,
};

export const isWorkflowId = (v: unknown): v is WorkflowId => typeof v === "string" && (WORKFLOW_IDS as readonly string[]).includes(v) && !!WORKFLOWS[v as WorkflowId];

/** The presets the picker shows, in order. */
export function listWorkflows(): WorkflowPreset[] {
  return WORKFLOW_IDS.map((id) => WORKFLOWS[id]).filter((p): p is WorkflowPreset => !!p);
}

export function getWorkflow(id: WorkflowId): WorkflowPreset {
  const p = WORKFLOWS[id];
  if (!p) throw new Error(`unknown workflow "${id}"`);
  return p;
}

/** What a session or a plan says about its workflow (old ones: only style + adLook). */
export interface WorkflowSelection {
  workflow?: WorkflowId | string | null;
  style?: PlanStyle | string | null;
  adLook?: LookPreset | string | null;
  /** a resolved spec's look (the worker only sees the spec) */
  look?: LookPreset | string | null;
}

/**
 * Which preset a session / plan / resolved spec belongs to. An explicit workflow wins; else the old fields map:
 * ad + the UGC look -> ad-ugc, any other ad -> ad-brand (adBlock(undefined) is the brand-film text), social -> social,
 * transition -> transition, action -> action, everything else (none, default, calm_wide) -> cinematic.
 */
export function workflowFor(sel: WorkflowSelection | null | undefined): WorkflowId {
  if (sel?.workflow && isWorkflowId(sel.workflow)) return sel.workflow;
  switch (sel?.style) {
    case "ad": return (sel.adLook ?? sel.look) === "ugc-phone" ? "ad-ugc" : "ad-brand";
    case "social": return "social";
    case "transition": return isWorkflowId("transition") ? "transition" : "cinematic";
    case "action": return "action";
    default: return "cinematic";
  }
}

export function workflowPresetFor(sel: WorkflowSelection | null | undefined): WorkflowPreset {
  return getWorkflow(workflowFor(sel));
}

/** The plan style a selection plans with: the preset's own, or one of its accepted variants (calm wide). */
export function planStyleFor(sel: WorkflowSelection | null | undefined): PlanStyle {
  const p = workflowPresetFor(sel);
  const s = sel?.style as PlanStyle | undefined;
  return s && (s === p.planStyle || p.planStyles?.includes(s)) ? s : p.planStyle;
}

/** The planner blocks for a selection: the preset's, plus its plan-style variant's (calm wide). */
export function plannerBlocksFor(sel: WorkflowSelection | null | undefined): PlannerBlockId[] {
  const p = workflowPresetFor(sel);
  return [...p.plannerBlocks, ...(STYLE_EXTRAS[planStyleFor(sel)]?.plannerBlocks ?? [])];
}

/** The plan checks for a selection: the preset's, plus its plan-style variant's (calm wide). */
export function checksFor(sel: WorkflowSelection | null | undefined): CheckId[] {
  const p = workflowPresetFor(sel);
  return [...p.checks, ...(STYLE_EXTRAS[planStyleFor(sel)]?.checks ?? [])];
}

/** The look a selection's keyframes use: the user's pick when the preset allows it, else the preset's default (or none). */
export function workflowLook(sel: WorkflowSelection | null | undefined): LookPreset | undefined {
  const p = workflowPresetFor(sel);
  const pick = (sel?.adLook ?? sel?.look) as LookPreset | undefined;
  if (pick && p.looks.includes(pick)) return pick;
  return undefined;
}

/** The cost cap for a film of this length: costCapUsd at capRefSec, scaled linearly, never below the base cap. */
export function capFor(preset: WorkflowPreset, durationSec: number): number {
  const scale = Math.max(1, durationSec / preset.capRefSec);
  return Math.round(preset.costCapUsd * scale * 100) / 100;
}
export * from "./render";

/** The brand-finishing steps the assembly runs for a plan (WORKFLOWS_PLAN Phase 2): only those its preset lists. */
export function brandSteps(sel: WorkflowSelection | null | undefined): { packshot: boolean; logo: boolean; c2pa: boolean; variants: boolean; any: boolean } {
  const f = workflowPresetFor(sel).finishing;
  const s = { packshot: f.includes("packshot"), logo: f.includes("logo"), c2pa: f.includes("c2pa"), variants: f.includes("variants") };
  return { ...s, any: s.packshot || s.logo || s.c2pa || s.variants };
}
export * from "./suggest";
export * from "./priceHint";
