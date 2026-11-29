import { z } from "zod";
import { ResolvedSpecSchema } from "./shotSpec";
import { RefMediaSchema } from "./falRefsSchema";
import { PerformanceClipSchema, WorldEditParamSchema } from "./videoEditSchema";
import { EraSchema, ExtrasSchema, LifeSchema } from "./world";

/** The five node types and their params (SPEC §5.1). */
export const NODE_TYPES = ["character_sheet", "location_ref", "shot_keyframe", "shot_video", "final_film"] as const;
export const NodeTypeSchema = z.enum(NODE_TYPES);
export type NodeType = z.infer<typeof NodeTypeSchema>;

export const CAMERAS = ["wide", "medium", "close", "over_shoulder"] as const;

/**
 * What the camera does during a shot (ViMax: camera movement is described apart from what the
 * people do). When the user named a move, their own words travel verbatim in cameraMoveText.
 */
export const CAMERA_MOVES = ["static", "pan", "tilt", "dolly_in", "dolly_out", "truck", "pedestal", "crane", "orbit", "helical", "tracking", "drone", "handheld"] as const;
export type CameraMove = (typeof CAMERA_MOVES)[number];

export const ParamsSchemas = {
  character_sheet: z.object({
    description: z.string().min(1).max(2000),
    style: z.string().max(500).default(""),
    // identity reference of a recurring person, animal or thing (never a pose or composition source)
    kind: z.enum(["person", "animal", "product", "vehicle", "object"]).optional(),
    referenceAssetKey: z.string().max(300).optional(), // made from the user's photo (role character/subject)
    view: z.enum(["front", "side", "back"]).optional(), // ViMax portraits: side/back are made from the front one
    // E2: a product's exact printed label text (brand name, line); every keyframe showing it is checked against it
    labelText: z.string().max(300).optional(),
  }),
  location_ref: z.object({
    description: z.string().min(1).max(2000),
    assetKey: z.string().max(300).optional(), // the user's photo IS the location plate (role location)
    platePeople: z.number().int().min(0).max(20).optional(), // people already in that photo (they become our subject)
    interior: z.boolean().optional(), // false = open air (no rooms, windows or ceilings)
    light: z.string().max(300).optional(), // this place's own light, written by the planner
    crowd: z.boolean().optional(), // bystanders belong here (a busy market): not counted as cast
    extras: ExtrasSchema.optional(), // F: the same background extras in every shot of this place
    era: EraSchema.optional(), // F: the period (the place's own, else the film's)
    life: LifeSchema.optional(), // A2: the place's everyday life (plate + judge: background people are expected)
  }),
  shot_keyframe: z.object({
    action: z.string().min(1).max(2000),
    camera: z.enum(CAMERAS),
    firstFrame: z.string().max(1200).optional(), // the planned still of the shot's first instant (R3)
    angle: z.enum(["eye_level", "low", "high", "overhead"]).optional(),
    people: z.number().int().min(0).max(10).optional(), // planned people in frame (gate)
    facing: z.enum(["camera", "side", "away"]).optional(), // away: no face reference image, appearance text only
    appearances: z.array(z.string().max(900)).max(6).optional(), // the appearance lock of every person shown
    accessories: z.array(z.string().max(80)).max(10).optional(), // the judge checks each one (a miss = regenerate)
    others: z.array(z.string().max(600)).max(6).optional(), // one-shot people/subjects: text only, no reference image
    styleAssetKey: z.string().max(300).optional(), // the user's photo as colour/mood reference (role style)
    framingText: z.string().max(200).optional(), // the user's own size/lens/speed words, verbatim
    emotion: z.string().max(200).optional(), // the user's own emotion words; the judge checks the face
    cameraMoveText: z.string().max(300).optional(), // the user's camera words, verbatim: the keyframe is the move's first instant
    scriptText: z.string().max(2000).optional(), // Part C: the user's script for this shot, verbatim
    spec: ResolvedSpecSchema.optional(), // Part B: the shot's resolved spec; when set, the prompt is compiled from it
    speaking: z.boolean().optional(), // lip-sync stream: a speaking shot's first frame shows a readable mouth
  }),
  shot_video: z.object({
    motionPrompt: z.string().min(1).max(2000),
    // Part 3 morph: this clip is a generated bridge from shot `from`'s last frame to shot `to`'s first frame (plan ids);
    // its parents are `from`'s shot_video and `to`'s shot_keyframe. Made only when MORPH_BRIDGES=1 (Wan FLF NOT deployed)
    // portal film: kind world_swap = the world transforms around the still anchor (2-4 s; Veo first + last frame with
    // PREMIUM_VIDEO=all, else Wan FLF); bridgePrompt = its prompt (shotSpec.bridgePrompt)
    bridge: z.object({ from: z.string().min(1).max(40), to: z.string().min(1).max(40), kind: z.enum(["morph", "world_swap"]).optional() }).optional(),
    bridgePrompt: z.string().max(2000).optional(),
    durationSec: z.number().int().min(1).max(10),
    motion: z.enum(["live", "ambient"]).optional(), // a plan note only: every shot is a video clip (the still is the GPU fallback)
    cameraMove: z.enum(CAMERA_MOVES).optional(),
    cameraMoveText: z.string().max(300).optional(), // the user's own words for the move, verbatim
    framingText: z.string().max(200).optional(), // "slow motion", "macro": the user's words, verbatim
    light: z.string().max(300).optional(), // light lock: the scene's light line, word for word as in the keyframe
    camera: z.enum(CAMERAS).optional(), // the shot size, for the lens line
    eyeLine: z.string().max(200).optional(), // where the people look (never the camera), for the Wan prompt
    spec: ResolvedSpecSchema.optional(), // Part B: the shot's resolved spec; when set, the Wan prompt is compiled from it
    // lip-sync stream: the slice of the user's recording this clip is lip-synced to (was stripped on a fresh build: the
    // schema did not list it, so createNodeIn dropped it; GAPS_1126 #1 found it)
    speech: z.object({ assetId: z.string().min(1).max(80), assetKey: z.string().max(300).optional(), inSec: z.number().min(0), outSec: z.number().positive(), source: z.enum(["shot", "track"]).optional(), tts: z.boolean().optional(), voiceOver: z.boolean().optional() }).optional(),
    // GAPS_1126 #1: the user's uploads sent as Seedance reference-to-video @Video / @Audio (only on shots that have them)
    refMedia: RefMediaSchema.optional(),
    // gap #19 (WORLD_EDIT=1): the real video's segment this world-B shot edits (videoEditRoute.ts)
    worldEdit: WorldEditParamSchema.optional(),
    // gap #20 (PERFORMANCE_TRANSFER=1): the user's own performance clip that drives the keyframe
    performance: PerformanceClipSchema.optional(),
    // H3 route (fal:h3, Shayan 2026-11-29): the user's own references in this shot (shotUserRefs); set only on fal:h3
    // nodes whose shot has one (every other node: no key, params and hash unchanged). Non-empty = H3 Max
    // reference-to-video, absent = H3 Max Turbo image-to-video.
    userRefs: z.array(z.enum(["person", "subject", "place", "video"])).max(12).optional(),
  }),
  final_film: z.object({
    // ordered shot_video node ids; empty means "use edge order"
    shotOrder: z.array(z.string()).default([]),
    // read by the assembly worker; without them here, parseParams stripped them on every save (bug: "final_film drops audio")
    onlyOrdered: z.boolean().optional(), // assemble only the shots in shotOrder
    finish: z.boolean().optional(), // per-film FINISH_ENABLED override
    editorPass: z.boolean().optional(), // per-film EDITOR_PASS override
    audio: z.boolean().optional(), // per-film AUDIO_ENABLED override
    loudness: z.enum(["social", "broadcast", "default"]).optional(), // per-film LOUDNESS_TARGET (assembly/loudness.ts)
  }),
} satisfies Record<NodeType, z.ZodType>;

export type NodeParams<T extends NodeType> = z.infer<(typeof ParamsSchemas)[T]>;

/** Validate params for a node type. Throws ZodError on bad input. */
export function parseParams(type: NodeType, params: unknown): Record<string, unknown> {
  return ParamsSchemas[type].parse(params) as Record<string, unknown>;
}

/**
 * Allowed edges: child type -> which parent types it accepts, and how many.
 * min is checked before generating; max is checked when adding an edge.
 */
export const INPUT_RULES: Record<NodeType, { from: NodeType; min: number; max: number }[]> = {
  character_sheet: [{ from: "character_sheet", min: 0, max: 1 }], // side/back portraits are made from the front one (ViMax)
  location_ref: [],
  shot_keyframe: [
    { from: "character_sheet", min: 0, max: Infinity }, // 0: places and things without people (a candle, a landscape)
    { from: "location_ref", min: 0, max: 1 },
    // PHASE 4 (CONTINUITY_LAST_FRAME=1): a shot that continues the previous one is made from that shot's
    // trimmed last frame, so its keyframe waits for the previous shot's video
    { from: "shot_video", min: 0, max: 1 },
    // portal film: the shot after a world swap EDITS the previous shot's keyframe (anchor lock), so it waits for it
    { from: "shot_keyframe", min: 0, max: 1 },
  ],
  // a bridge clip (params.bridge) also takes the previous shot's video (its last frame is the bridge's first)
  shot_video: [{ from: "shot_keyframe", min: 1, max: 1 }, { from: "shot_video", min: 0, max: 1 }],
  final_film: [{ from: "shot_video", min: 1, max: Infinity }],
};

/**
 * Can an edge fromType -> toType be added, given the child's current parent types?
 * Returns an error message, or null when the edge is allowed.
 */
export function checkEdgeTypes(fromType: NodeType, toType: NodeType, existingParentTypes: NodeType[]): string | null {
  const rule = INPUT_RULES[toType].find((r) => r.from === fromType);
  if (!rule) {
    const allowed = INPUT_RULES[toType].map((r) => r.from);
    return allowed.length === 0
      ? `${toType} takes no inputs`
      : `${toType} only accepts inputs from ${allowed.join(", ")}, not ${fromType}`;
  }
  const count = existingParentTypes.filter((t) => t === fromType).length;
  if (count + 1 > rule.max) return `${toType} accepts at most ${rule.max} ${fromType} input(s)`;
  return null;
}

/** Before generating: does the node have the minimum inputs? Returns an error or null. */
export function checkRequiredInputs(type: NodeType, parentTypes: NodeType[]): string | null {
  for (const rule of INPUT_RULES[type]) {
    const count = parentTypes.filter((t) => t === rule.from).length;
    if (count < rule.min) return `${type} needs at least ${rule.min} ${rule.from} input(s)`;
  }
  return null;
}
