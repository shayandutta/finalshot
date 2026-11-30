import { z } from "zod";
import { CREDIT_COSTS } from "./costs";
import type { ShotList } from "./shotList";
import type { ConceptOffer } from "./concept";
import { getWorkflow, isWorkflowId, planStyleFor, workflowLook } from "./workflows/index";
import { WORKFLOW_IDS, type WorkflowId } from "./workflows/types";
import { FilmInputsSchema, type FilmInputs } from "./inputs/filmInputs";
import { STYLE_BIBLE_IDS, type StyleBibleId } from "./style/bibles";
import { VIDEO_CHOICES, type VideoChoice } from "./models";
import type { PreflightQuestion } from "./preflightTypes";

/**
 * Film aspect ratios -> the assembled film's size (SD routes; Modal clips use the HD table below). Gap #13 (ads):
 * "2.39:1" (scope) is a film frame only: no image or video model renders it, so its keyframes and clips are made at
 * RENDER_ASPECT (16:9) and the editor's scale-to-cover + centre crop (assembly/editor.ts) cuts the film to 2.39:1.
 */
export const ASPECTS = {
  "16:9": { width: 832, height: 480 },
  "9:16": { width: 480, height: 832 },
  "1:1": { width: 640, height: 640 },
  "4:3": { width: 640, height: 480 }, // Part 2 item 9: the 4:3 option (planner + keyframe + video sizes + editor)
  "2.39:1": { width: 832, height: 348 }, // 832 / 2.39 = 348.1 -> 348 (even, for H.264)
} as const;
export type Aspect = keyof typeof ASPECTS;
/** Every film aspect, in picker order (the first is the default). */
export const ASPECT_IDS = ["16:9", "9:16", "1:1", "4:3", "2.39:1"] as const satisfies readonly Aspect[];
export const isAspect = (a: unknown): a is Aspect => typeof a === "string" && (ASPECT_IDS as readonly string[]).includes(a);
/** Aspects the models never render: the frame they are rendered at (the editor centre-crops to the film's aspect). */
export const RENDER_ASPECT: Partial<Record<Aspect, Aspect>> = { "2.39:1": "16:9" };
/** The aspect keyframes and clips are made at (the film's own, except scope -> 16:9). Unknown -> 16:9. */
export const renderAspect = (aspect: string | null | undefined): Aspect => {
  const a = isAspect(aspect) ? aspect : "16:9";
  return RENDER_ASPECT[a] ?? a;
};
/** The assembled film's size (SD routes). */
export const sizeFor = (aspect: string | null | undefined) => ASPECTS[(aspect ?? "16:9") as Aspect] ?? ASPECTS["16:9"];

/** Modal (H100) renders clips at 720p, as in the bake-off; the rest stay at sizeFor(). */
const HD: Record<Aspect, { width: number; height: number }> = { "16:9": { width: 1280, height: 720 }, "9:16": { width: 720, height: 1280 }, "1:1": { width: 960, height: 960 }, "4:3": { width: 960, height: 720 }, "2.39:1": { width: 1280, height: 536 } };
/** The size a CLIP is rendered at (the render aspect: a scope film's clips are 16:9). */
export function videoSizeFor(aspect: string | null | undefined, modelId?: string | null): { width: number; height: number } {
  return filmSizeFor(renderAspect(aspect), modelId);
}
/** The ASSEMBLED film's size: the film's own aspect at the live model's resolution (equals videoSizeFor except scope). */
export function filmSizeFor(aspect: string | null | undefined, modelId?: string | null): { width: number; height: number } {
  if (modelId?.startsWith("modal:") || (modelId?.startsWith("fal:") && !modelId.includes("/fast/"))) return HD[(aspect ?? "16:9") as Aspect] ?? HD["16:9"];
  return sizeFor(aspect);
}

/**
 * Still images are made at >= 1024px on the long side (realism: small renders look plastic);
 * the video stage scales them down to sizeFor(). Character references are a portrait full body.
 * A scope film's keyframes are 16:9 (its render aspect); the top and bottom ~13% are cropped in the edit.
 */
const IMAGE_SIZES: Record<Aspect, { width: number; height: number }> = { "16:9": { width: 1024, height: 576 }, "9:16": { width: 576, height: 1024 }, "1:1": { width: 1024, height: 1024 }, "4:3": { width: 1024, height: 768 }, "2.39:1": { width: 1024, height: 576 } };
export function imageSizeFor(aspect: string | null | undefined, nodeType?: string): { width: number; height: number } {
  if (nodeType === "character_sheet") return { width: 768, height: 1024 };
  return IMAGE_SIZES[renderAspect(aspect)];
}

/**
 * The centre crop that turns a W x H render into the film's aspect (what the editor's scale-to-cover + crop keeps), as
 * fractions of the render: e.g. a 16:9 render for a 2.39:1 film keeps the middle 74.4% of its height. Pure.
 */
export function centreCropOf(renderW: number, renderH: number, aspect: string): { keepW: number; keepH: number } {
  const [a, b] = (isAspect(aspect) ? aspect : "16:9").split(":").map(Number) as [number, number];
  const r = a / b; // the nominal ratio (the SD sizes round: 832x480 is 1.733)
  const rr = renderW / renderH;
  return rr > r ? { keepW: r / rr, keepH: 1 } : { keepW: 1, keepH: rr / r };
}

/** Output frame rates (gap #13): 24 is the default and what the editor cuts at; 25 / 30 are conformed after the edit. */
export const FILM_FPS_OPTIONS = [24, 25, 30] as const;
export type FilmFps = (typeof FILM_FPS_OPTIONS)[number];
/** The film's output fps from the session's first user message (absent = 24). */
export function filmFpsOf(messages: unknown): FilmFps {
  const first = Array.isArray(messages) ? (messages as { role?: string; fps?: unknown }[]).find((m) => m?.role === "user") : undefined;
  return first?.fps === 25 || first?.fps === 30 ? first.fps : 24;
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
  kind: "text" | "steps" | "plan" | "progress" | "concepts" | "question";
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
  fps?: 25 | 30; // gap #13: the film's output frame rate (absent = 24)
  styleBible?: StyleBibleId; // gap #7: the style bible picked in the composer (packages/shared/src/style)
  coverage?: boolean; // ads gaps #2/#3: plan scene blocking maps + coverage (master, mediums, close-ups, reactions, inserts)
  creative?: boolean; // ads gap #1: the creative director step (premise, beats, lines, tagline) on (true) / off (false); unset = on for ad presets
  concepts?: true; // Part 1: the Creative Director stage runs first (3 concepts, the user picks one)
  offer?: ConceptOffer; // kind "concepts": the 3 concepts, their scores, the pre-selected one and the user's pick
  steps?: StepState[];
  summary?: string; // "Planned in 11s · 4 shots"
  plan?: ShotList;
  estimate?: number;
  superseded?: boolean;
  // Round 2c ("never reject, ask instead")
  questions?: PreflightQuestion[]; // kind "question": the "Before we start" card; kind "plan": questions on the plan card
  stage?: "start" | "message" | "approve" | "animate"; // kind "question": what answering continues (planning, a queued follow-up, approve, animate)
  resume?: string; // kind "question": the session status to go back to once answered
  answered?: { id: string; option: number; label: string }[]; // kind "question": the answers given so far
  acks?: string[]; // first user message: the questions accepted as they are
  scriptFit?: "tighten" | "best_parts"; // first user message: how to fit a script longer than the film
  queued?: true; // a user message sent while planning / generating: applied once that finishes
  remake?: true; // Leftovers L3: an assistant note for a Remake pressed while generating (with queued: run when this take finishes)
  problems?: string[]; // kind "plan": checks still failing after the repairs (marked on the card: Fix it / Keep it)
  ok?: ("cap" | "realPeople" | "noAiVoice" | "noPremium")[]; // kind "plan": what the user accepted at approve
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
  aspect: z.enum(ASPECT_IDS).default("16:9"),
  // gap #13: output frame rate (24 default: the editor cuts at 24; 25 / 30 are conformed after the edit)
  fps: z.union([z.literal(24), z.literal(25), z.literal(30)]).optional(),
  // gap #7: a style bible (framing, palette, lenses, moves, acting, grade); stored on the first message for the planner
  styleBible: z.enum(STYLE_BIBLE_IDS).optional(),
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
  // E3 Ad mode: the look (one of the presets the owner's blind ratings backed)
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
  // the picker (every VIDEO_CHOICES id, fal ones included); empty = the default. Whether it can run HERE is the
  // API's check (videoChoiceUnavailable: e.g. a fal model without FAL_KEY is refused with the reason, never swapped)
  videoModel: z.enum(VIDEO_CHOICES.map((c) => c.id) as [VideoChoice, ...VideoChoice[]]).optional(),
  // No checkbox any more: the planner flags real people (ShotList.realPeople) and photos with a face
  // need the user's permission. TODO(auth): one-time terms acceptance when accounts land.
  fictional: z.literal(true).optional(),
  // Round 2c: "Before we start" answers given in the composer: questions accepted as they are, and how to fit a long script
  acks: z.array(z.string().max(120)).max(30).optional(),
  scriptFit: z.enum(["tighten", "best_parts"]).optional(),
  // the user's own empty project to plan in (Films -> "New film" makes it first); left out = a new "Untitled film"
  projectId: z.string().min(1).max(40).optional(),
});
export const SessionMessageBody = SessionCreateBody.omit({ projectId: true, acks: true, scriptFit: true,  aspect: true, durationSec: true, videoModel: true, fps: true, styleBible: true, inputKind: true, referenceVideo: true, planner: true, style: true, workflow: true, inputs: true, concepts: true, creative: true, coverage: true }).partial({ fictional: true });

/** Part 1: the user's pick on the concepts card (or a new set of 3, optionally steered by a note). */
export const ConceptChooseBody = z.union([z.object({ index: z.number().int().min(0).max(2) }), z.object({ skip: z.literal(true) })]);
/** Round 2c: the user's answer to a "Before we start" question (the option is looked up on the server, never sent). */
export const SessionAnswerBody = z.object({ questionId: z.string().min(1).max(160), option: z.number().int().min(0).max(9) });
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
