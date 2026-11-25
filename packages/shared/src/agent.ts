import { z } from "zod";
import { CREDIT_COSTS } from "./costs";
import type { ShotList } from "./shotList";
import type { ConceptOffer } from "./concept";
import { getWorkflow, isWorkflowId, planStyleFor, workflowLook } from "./workflows/index";
import { WORKFLOW_IDS, type WorkflowId } from "./workflows/types";
import { FilmInputsSchema, type FilmInputs } from "./inputs/filmInputs";

/** Film aspect ratios -> generation size (images, video clips and the assembled film). */
export const ASPECTS = {
  "16:9": { width: 832, height: 480 },
  "9:16": { width: 480, height: 832 },
  "1:1": { width: 640, height: 640 },
  "4:3": { width: 640, height: 480 }, // Part 2 item 9: the 4:3 option (planner + keyframe + video sizes + editor)
} as const;
export type Aspect = keyof typeof ASPECTS;
export const sizeFor = (aspect: string | null | undefined) => ASPECTS[(aspect ?? "16:9") as Aspect] ?? ASPECTS["16:9"];

/** Modal (H100) renders clips at 720p, as in the bake-off; Kaggle and the rest stay at sizeFor(). */
const HD: Record<Aspect, { width: number; height: number }> = { "16:9": { width: 1280, height: 720 }, "9:16": { width: 720, height: 1280 }, "1:1": { width: 960, height: 960 }, "4:3": { width: 960, height: 720 } };
export function videoSizeFor(aspect: string | null | undefined, modelId?: string | null): { width: number; height: number } {
  if (modelId?.startsWith("modal:")) return HD[(aspect ?? "16:9") as Aspect] ?? HD["16:9"];
  return sizeFor(aspect);
}

/**
 * Still images are made at >= 1024px on the long side (realism: small renders look plastic);
 * the video stage scales them down to sizeFor(). Character references are a portrait full body.
 */
const IMAGE_SIZES: Record<Aspect, { width: number; height: number }> = { "16:9": { width: 1024, height: 576 }, "9:16": { width: 576, height: 1024 }, "1:1": { width: 1024, height: 1024 }, "4:3": { width: 1024, height: 768 } };
export function imageSizeFor(aspect: string | null | undefined, nodeType?: string): { width: number; height: number } {
  if (nodeType === "character_sheet") return { width: 768, height: 1024 };
  return IMAGE_SIZES[(aspect ?? "16:9") as Aspect] ?? IMAGE_SIZES["16:9"];
}

/** A2.5: the composer offers 15 / 30 / 60 s (default 30); the session accepts any whole 4-60 s (golden ideas). */
export const DURATIONS = [15, 30, 60] as const;
/**
 * Part 8 social format: the "social" style is a vertical film of at most 35 s (SOCIAL_MAX_SEC in shotSpec.ts). Code
 * sets the aspect and caps the length when a session is created with it. Pure.
 */
export function withFormat<T extends { aspect: string; durationSec: number; style?: string; workflow?: string; adLook?: string }>(input: T): T {
  // WORKFLOWS_PLAN Phase 3: an explicit workflow sets the plan style, the look (the user's pick when the preset allows
  // it, else its default), an aspect the preset offers and its length limit; the old style rules below still apply
  let body = input;
  if (body.workflow && isWorkflowId(body.workflow)) {
    const p = getWorkflow(body.workflow);
    const look = workflowLook({ workflow: body.workflow, adLook: body.adLook }) ?? p.looks[0];
    body = { ...body, style: planStyleFor({ workflow: body.workflow, style: body.style }), ...(look ? { adLook: look } : {}), aspect: (p.aspects as string[]).includes(body.aspect) ? body.aspect : p.aspects[0]!, durationSec: Math.min(body.durationSec, p.maxSec) };
  }
  if (body.style === "ad") return { ...body, durationSec: Math.min(body.durationSec, 60) }; // E3: the aspect is the brand's choice
  if (body.style !== "social") return body;
  return { ...body, aspect: "9:16", durationSec: Math.min(body.durationSec, 35) };
}
export const DEFAULT_DURATION = 30;
export const MIN_FILM_SEC = 4;
export const MAX_SESSION_SEC = 60;

/** The agent's planning steps, in order (QUICKSTART_CHAT §3). */
export const AGENT_STEPS = [
  { id: "read", label: "Reading your script", phase: "Understanding request" },
  { id: "understand", label: "Understanding the request", phase: "Understanding request" },
  { id: "concept", label: "Developing 3 concepts", phase: "Creative direction" },
  { id: "creative", label: "Writing the ad's idea and script", phase: "Creative direction" },
  { id: "video", label: "Reading the reference video", phase: "Understanding request" },
  { id: "story", label: "Writing the story and script", phase: "Planning the film" },
  { id: "plan", label: "Planning the storyboard", phase: "Planning the film" },
  { id: "check", label: "Checking the plan", phase: "Planning the film" },
  { id: "refs", label: "Choosing references for each shot", phase: "Planning the film" },
  { id: "estimate", label: "Estimating cost", phase: "Planning the film" },
  { id: "save", label: "Saving the plan", phase: "Planning the film" },
] as const;
export type AgentStepId = (typeof AGENT_STEPS)[number]["id"];

export interface StepState {
  id: AgentStepId;
  status: "pending" | "active" | "done" | "error";
  startedAt?: string;
  endedAt?: string;
  note?: string;
}

/** Messages in a Quickstart thread (stored on the session, so a reload restores everything). */
export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  kind: "text" | "steps" | "plan" | "progress" | "concepts";
  ts: string;
  text?: string;
  attachments?: { id: string; url?: string }[];
  inputKind?: "script"; // the first message is a full script (ViMax Script2Video), not an idea
  referenceVideo?: { assetId: string; role: "structure" | "style" | "motion" | "world_a" }; // A2.5; world_a: WORKFLOWS_PLAN §4e-2
  planner?: "claude"; // this session plans on Claude (the planner A/B); default = the server's planner
  inputs?: FilmInputs; // WORKFLOWS_PLAN §4h (Phase 6d): what the user brought (photos, video, audio, script, voice)
  workflow?: WorkflowId; // WORKFLOWS_PLAN Phase 3: the preset picked in the composer ("What are you making?")
  style?: "calm_wide" | "social" | "ad" | "transition" | "action"; // Part B / Part 8 / E3: the planner style picked for this session (default = none)
  adLook?: "ugc-phone" | "brand-overcast" | "brand-teal-orange" | "brand-practical-dusk"; // E3: the ad's look
  coverage?: boolean; // ads gaps #2/#3: plan scene blocking maps + coverage (master, mediums, close-ups, reactions, inserts)
  creative?: boolean; // ads gap #1: the creative director step (premise, beats, lines, tagline) on (true) / off (false); unset = on for ad presets
  concepts?: true; // Part 1: the Creative Director stage runs first (3 concepts, the user picks one)
  offer?: ConceptOffer; // kind "concepts": the 3 concepts, their scores, the pre-selected one and the user's pick
  steps?: StepState[];
  summary?: string; // "Planned in 11s · 4 shots"
  plan?: ShotList;
  estimate?: number;
  superseded?: boolean;
}

export const AgentStepEventSchema = z.object({
  type: z.literal("agent.step"),
  projectId: z.string(),
  sessionId: z.string(),
  phase: z.string(),
  step: z.string(),
  status: z.enum(["active", "done", "error"]),
  startedAt: z.string(),
  endedAt: z.string().optional(),
  note: z.string().optional(),
});
export const PlanReadyEventSchema = z.object({ type: z.literal("plan.ready"), projectId: z.string(), sessionId: z.string() });
export const AgentEventSchema = z.discriminatedUnion("type", [AgentStepEventSchema, PlanReadyEventSchema]);
export type AgentEvent = z.infer<typeof AgentEventSchema>;

export const SessionCreateBody = z.object({
  text: z.string().min(3).max(8000),
  aspect: z.enum(["16:9", "9:16", "1:1", "4:3"]).default("16:9"),
  durationSec: z.number().int().min(4).max(60).default(30),
  // ViMax's two ways in: a short idea (story -> script -> shots) or a full script the user pastes (script -> shots)
  inputKind: z.enum(["idea", "script"]).default("idea"),
  // A2.5: an uploaded reference video and what to copy from it (never people's likeness, logos or text)
  referenceVideo: z.object({ assetId: z.string(), role: z.enum(["structure", "style", "motion", "world_a"]) }).optional(),
  attachmentIds: z.array(z.string()).max(4).default([]),
  // the planner A/B (2026-11-22): plan this session on Claude; needs ANTHROPIC_API_KEY on the server
  planner: z.enum(["claude"]).optional(),
  // Part B planner style (supervisor, 2026-11-22; off unless picked): "calm_wide" = fewer, longer, mostly wide
  // locked-off shots with the subject small and exactly one close-up as the emotional hero shot
  // Part 8: "social" = vertical 9:16, <= 35 s, a hook in the first 2 s, text overlays (withFormat)
  style: z.enum(["default", "calm_wide", "social", "ad", "transition", "action"]).optional(),
  // E3 Ad mode: the look (one of the presets Shayan's blind ratings backed)
  adLook: z.enum(["ugc-phone", "brand-overcast", "brand-teal-orange", "brand-practical-dusk"]).optional(),
  // WORKFLOWS_PLAN Phase 3: what the user is making (the preset); old clients send only style + adLook
  workflow: z.enum(WORKFLOW_IDS).optional(),
  // WORKFLOWS_PLAN §4h (Phase 6d): what the user brought; the mode (M1-M5) is worked out in code
  inputs: FilmInputsSchema.optional(),
  // Part 1 Creative Director: 3 concepts first, the user picks one (the composer: on for Idea mode, an optional
  // layer for Script mode, off by default there); left out = off (API clients and golden runs plan straight away)
  concepts: z.boolean().optional(),
  // ads gap #1: the creative director step before the shot list (premise -> beats -> lines -> tagline / CTA); left out =
  // on for the ad presets (ad-ugc, ad-brand), off otherwise; true / false forces it
  creative: z.boolean().optional(),
  // ads gaps #2/#3: plan a blocking map per scene and cover it from many angles (on by default for the action preset
  // and whenever the creative step ran)
  coverage: z.boolean().optional(),
  videoModel: z.enum(["modal:wan22", "modal:ltx2", "kaggle:wan2.2-ti2v-5b"]).optional(), // the picker; empty = the default
  // No checkbox any more: the planner flags real people (ShotList.realPeople) and photos with a face
  // need the user's permission. TODO(auth): one-time terms acceptance when accounts land.
  fictional: z.literal(true).optional(),
});
export const SessionMessageBody = SessionCreateBody.omit({ aspect: true, durationSec: true, videoModel: true, inputKind: true, referenceVideo: true, planner: true, style: true, workflow: true, inputs: true, concepts: true, creative: true, coverage: true }).partial({ fictional: true });

/** Part 1: the user's pick on the concepts card (or a new set of 3, optionally steered by a note). */
export const ConceptChooseBody = z.union([z.object({ index: z.number().int().min(0).max(2) }), z.object({ skip: z.literal(true) })]);
export const ConceptRegenerateBody = z.object({ note: z.string().max(1000).optional() });

/** Credits the plan will cost once generated (same table the jobs use). */
export function estimatePlanCredits(plan: ShotList): number {
  return (
    plan.characters.length * CREDIT_COSTS.character_sheet +
    plan.locations.length * CREDIT_COSTS.location_ref +
    plan.shots.reduce((s, x) => s + CREDIT_COSTS.shot_keyframe + CREDIT_COSTS.shot_video_per_sec * x.durationSec, 0) +
    CREDIT_COSTS.final_film
  );
}
