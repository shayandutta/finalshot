import { STYLE_BIBLE_IDS } from "./style/bibles";
import { ACTION_BEATS, ContactPlanSchema } from "./action";
import { blockingFor, blockingLines, COVERAGE_ROLES } from "./blocking";
import { PlannedTextListSchema } from "./inPictureText";
import { heldObjects, mergeStates, poseKey, wardrobeStatesIn } from "./shotStates";
import { z } from "zod";
import { ShotSpeechSchema } from "./voice/speechSchema";
import { PerformanceClipSchema } from "./videoEditSchema";
import { asksForCameraLook } from "./continuity";
import { eyeLineFor } from "./realism";
import { LifeSchema, placeLife, SurrealListSchema, SurrealSchema } from "./world";
import type { Shot, ShotList } from "./shotList";
import { workflowLook } from "./workflows/index";

/**
 * Part B: Shot Spec v2 (Shayan 2026-11-22). Every shot carries explicit, typed fields, and the keyframe and Wan
 * prompts are COMPILED from them by code (compilePrompt.ts). Every field is optional on a plan: resolveSpec fills
 * the missing ones from what older plans already have (camera, angle, facing, cameraMove, direction, firstFrame),
 * so old plans load and compile the same way. In Script mode the script's own words win (resolveSpec reads them).
 */
export const SHOT_SIZES = ["extreme_wide", "wide", "medium_wide", "medium", "close", "extreme_close"] as const;
export type ShotSize = (typeof SHOT_SIZES)[number];
export const THIRDS = ["left", "centre", "right"] as const;
export type Third = (typeof THIRDS)[number];
/** Which way the main subject faces in the frame: toward the camera, away, screen-left, screen-right, three-quarter. */
export const SPEC_FACINGS = ["toward", "away", "left", "right", "three_quarter"] as const;
export type SpecFacing = (typeof SPEC_FACINGS)[number];
export const HEADROOMS = ["tight", "normal", "generous"] as const;
export const CAMERA_HEIGHTS = ["ground", "knee", "waist", "eye", "high", "overhead"] as const;
/**
 * Camera-move presets (Part 8 kinetic camera library); WAN_MOVE is the wording Wan gets for each one. The first 12 are
 * the Part B presets (their wording is unchanged, so older plans compile to the same prompts); tracking and drone stay
 * for older plans. CAMERA_LIBRARY says which ENGINE makes each move.
 */
export const CAMERA_PRESETS = ["static", "push_in", "pull_out", "pan_left", "pan_right", "tilt_up", "tilt_down", "tracking", "orbit", "handheld", "crane_up", "drone",
  "crane_down", "fpv", "crash_zoom_in", "crash_zoom_out", "dolly_zoom", "whip_pan", "hyperlapse", "head_tracking", "bullet_time",
  // batch 2 (Shayan 2026-11-23): action-movie tracking through a lively place: follow from behind, beside, or leading in front
  "track_behind", "track_beside", "track_front"] as const;
export type CameraPreset = (typeof CAMERA_PRESETS)[number];
export const PLAN_STYLES = ["default", "calm_wide", "social", "ad", "transition", "action"] as const; // E3: "ad" (adMode.ts); WORKFLOWS_PLAN: "transition"; action motion item 7: "action" (action.ts checkAction)
export type PlanStyle = (typeof PLAN_STYLES)[number];
/**
 * Batch 2 (A2, Shayan 2026-11-23): what the place's background people do in this shot: none (as planned), passes (they
 * walk past, some close to the lens: foreground parallax), reacts (they react to the main person moving through them:
 * heads turn, someone steps aside, a cyclist swerves, a car brakes). Set only when the plan says so.
 */
export const CROWD_MODES = ["none", "passes", "reacts"] as const;
export type CrowdMode = (typeof CROWD_MODES)[number];
/** C7: how fast the action moves (derived from the action words, editable on the card). */
export const INTENSITIES = ["calm", "brisk", "fast"] as const;
export type Intensity = (typeof INTENSITIES)[number];
/** Part 2: where the horizon sits in the frame (composition varies it across a motif). */
export const HORIZONS = ["low", "middle", "high"] as const;
export type Horizon = (typeof HORIZONS)[number];
/**
 * Part 3: how a shot hands over to the next one. cut = a plain cut; match_cut = this shot's end pose/shape is the
 * next shot's start pose/shape in a different world; push_through = the camera pushes into an object and the next
 * shot emerges from the same object; whip_pan = a fast pan + motion blur out of this shot into the next (editor
 * only); object_wipe = a page/curtain/shape sweeps across the frame (editor template); morph = a generated 1-2 s
 * bridge from this shot's last frame to the next shot's first frame (Wan first-last-frame; NOT deployed yet).
 * Portal film (Shayan 2026-11-23): world_swap = the anchor object (a door) and the character stay exactly where they
 * are in the frame while only the world around them changes (place, light, life, surreal): the next shot copies this
 * shot's framing and pose, and its keyframe is an EDIT of this shot's keyframe (anchor-locked). turn_reveal = this shot
 * ends with the character turning around; the next shot starts on the turn completed, in the changed world (the same
 * anchor-locked keyframe edit, the person now turned); the editor cuts ON the turn (match on action, no bridge).
 */
// WORKFLOWS_PLAN §4c: the transition film's switch styles (snap_flash, blink, phone_portal: made in the edit; Phase 5)
export const TRANSITIONS = ["cut", "match_cut", "push_through", "whip_pan", "object_wipe", "morph", "world_swap", "turn_reveal", "snap_flash", "blink", "phone_portal"] as const;
export type Transition = (typeof TRANSITIONS)[number];
/** Portal film: the transitions whose next shot keeps this shot's anchor object + character exactly in place. */
// WORKFLOWS_PLAN Phase 5: a blink keeps the same eye close-up across the switch (B's keyframe edits A's: the same face)
export const ANCHOR_LOCKED_TRANSITIONS: readonly Transition[] = ["world_swap", "turn_reveal", "blink"];
/** Portal film turn reveal: where a person faces after turning around. */
export const TURNED_FACING: Record<SpecFacing, SpecFacing> = { away: "three_quarter", toward: "away", three_quarter: "away", left: "right", right: "left" };
/** Words that say a person turns around (a turn reveal's last action). */
export const TURN_AROUND = /\b(?:turns?|turning|turned|spins?|spinning|spun|whirls?|whirling|wheels?)\s+(?:a)?round\b|\blooks? back over (?:her|his|their) shoulder\b|\bturns? to face\b/i;
export const isAnchorLocked = (t: string | undefined): boolean => !!t && (ANCHOR_LOCKED_TRANSITIONS as readonly string[]).includes(t);
export const WIPE_STYLES = ["page", "curtain", "shape"] as const;
export type WipeStyle = (typeof WIPE_STYLES)[number];
/** Part 2: "small in the frame" = the subject is at most this share of the frame's height. */
export const SMALL_SUBJECT_MAX_PCT = 20;
/** Part 2 rhythm: on-screen lengths are whole half-seconds (a flash burst is 0.5 s, cut from a longer clip). */
export const FLASH_SEC = 0.5;

/**
 * Part 8: which engine makes a camera move.
 * - POST: the editor, free (ffmpeg on the cut clip): crash zoom in/out, dolly-zoom feel, handheld shake, whip pan (the
 *   Part 3 transition), hyperlapse (the Part 2 speed change). The clip itself is generated with `base`'s wording.
 * - WAN_CAM: the generation moves the camera: Wan2.2-Fun-Camera-Control when it is deployed (`wanCam` = the VideoX-Fun
 *   pose code, modal/wan_camera.py CAMERA_CODES), until then the camera words in the Wan prompt (WAN_MOVE).
 * - PREMIUM: hero shot only, a premium video route (FPV, orbit, bullet time; Veo) that is OFF until Shayan approves a
 *   price; until then the Wan words (premiumRoute).
 * big = a "big" move: at most one per 10 s of film, on the emotional peak (checkCameraMoves).
 */
export const CAMERA_ENGINES = ["POST", "WAN_CAM", "PREMIUM"] as const;
export type CameraEngine = (typeof CAMERA_ENGINES)[number];
export interface CameraPresetInfo {
  name: string;
  engine: CameraEngine;
  /** the Wan prompt's camera words for this move */
  wan: string;
  big?: boolean;
  /** WAN_CAM: the VideoX-Fun pose file (null = no camera-control preset: always the words) */
  wanCam?: string | null;
  /** POST: the move the clip is generated with when this is the shot's only move */
  base?: CameraPreset;
}
const STATIC_WORDS = "Static locked-off camera on a tripod, the frame does not move";
const PUSH_WORDS = "The camera pushes in slowly and steadily toward the subject";
export const CAMERA_LIBRARY: Record<CameraPreset, CameraPresetInfo> = {
  static: { name: "Static", engine: "WAN_CAM", wan: STATIC_WORDS, wanCam: "STATIC" },
  push_in: { name: "Push in", engine: "WAN_CAM", wan: PUSH_WORDS, wanCam: "Zoom_In" },
  pull_out: { name: "Pull out", engine: "WAN_CAM", wan: "The camera pulls back slowly and steadily, revealing more of the place", wanCam: "Zoom_Out" },
  pan_left: { name: "Pan left", engine: "WAN_CAM", wan: "The camera pans slowly to the left", wanCam: "Pan_Left" },
  pan_right: { name: "Pan right", engine: "WAN_CAM", wan: "The camera pans slowly to the right", wanCam: "Pan_Right" },
  tilt_up: { name: "Tilt up", engine: "WAN_CAM", wan: "The camera tilts slowly upward", wanCam: "Pan_Up" },
  tilt_down: { name: "Tilt down", engine: "WAN_CAM", wan: "The camera tilts slowly downward", wanCam: "Pan_Down" },
  tracking: { name: "Tracking", engine: "WAN_CAM", wan: "The camera tracks smoothly alongside the subject at the same pace", wanCam: null },
  orbit: { name: "Orbit", engine: "PREMIUM", wan: "The camera orbits slowly around the subject" },
  handheld: { name: "Handheld", engine: "POST", wan: "Handheld camera with a slight natural sway", base: "handheld" },
  crane_up: { name: "Crane up", engine: "WAN_CAM", wan: "The camera rises slowly on a crane", wanCam: "Pan_Up" },
  drone: { name: "Drone", engine: "WAN_CAM", wan: "Aerial drone shot, flying slowly and steadily", wanCam: null },
  crane_down: { name: "Crane down", engine: "WAN_CAM", wan: "The camera lowers slowly on a crane", wanCam: "Pan_Down" },
  fpv: { name: "FPV flight", engine: "PREMIUM", big: true, wan: "First-person drone flight, the camera flies fast and low through the scene, banking smoothly" },
  crash_zoom_in: { name: "Crash zoom in", engine: "POST", big: true, wan: STATIC_WORDS, base: "static" },
  crash_zoom_out: { name: "Crash zoom out", engine: "POST", big: true, wan: STATIC_WORDS, base: "static" },
  dolly_zoom: { name: "Dolly zoom", engine: "POST", big: true, wan: PUSH_WORDS, base: "push_in" },
  whip_pan: { name: "Whip pan", engine: "POST", wan: STATIC_WORDS, base: "static" },
  hyperlapse: { name: "Hyperlapse", engine: "POST", wan: "Time-lapse: the camera glides slowly and steadily forward while clouds, light and people move fast", base: "hyperlapse" },
  head_tracking: { name: "Head tracking", engine: "WAN_CAM", wan: "The camera follows the subject's head closely, keeping the face steady in the frame as they move", wanCam: null },
  bullet_time: { name: "Bullet time", engine: "PREMIUM", big: true, wan: "Bullet time: the moment almost freezes while the camera arcs slowly around the subject" },
  // batch 2: action tracking through a lively place; Veo makes them (PREMIUM_VIDEO=all, VEO_MOVE), Wan gets these words
  track_behind: { name: "Track from behind", engine: "PREMIUM", wan: "The camera follows close behind the subject, keeping pace with them, handheld energy, people passing close to the lens" },
  track_beside: { name: "Track beside", engine: "PREMIUM", wan: "The camera tracks beside the subject at their speed, handheld energy, people passing close to the lens" },
  track_front: { name: "Track leading", engine: "PREMIUM", wan: "The camera moves backward in front of the subject, leading them at their speed, handheld energy, people passing close to the lens" },
};
/** The mapping table: preset -> Wan-friendly wording (plain, physical, one move, positive phrasing). */
export const WAN_MOVE = Object.fromEntries(CAMERA_PRESETS.map((p) => [p, CAMERA_LIBRARY[p].wan])) as Record<CameraPreset, string>;
/**
 * A1: the camera phrase Veo gets for each generation move (Veo follows cinematography terms; no pose files). A POST move
 * is still made by the editor: the clip is generated with its base move's phrase (cameraSplit), as on Wan. Veo makes the
 * PREMIUM moves (orbit, FPV, bullet time) itself.
 */
export const VEO_MOVE: Record<CameraPreset, string> = {
  static: "Locked-off static shot on a tripod; the frame does not move",
  push_in: "Slow, steady dolly push-in toward the subject",
  pull_out: "Slow, steady dolly pull-back, revealing more of the place",
  pan_left: "Smooth slow pan to the left",
  pan_right: "Smooth slow pan to the right",
  tilt_up: "Smooth slow tilt up",
  tilt_down: "Smooth slow tilt down",
  tracking: "Smooth tracking shot moving alongside the subject at the same pace",
  orbit: "Smooth arc shot: the camera orbits around the subject",
  handheld: "Handheld camera with a slight natural sway",
  crane_up: "Crane shot rising smoothly upward",
  drone: "Aerial drone shot flying slowly and steadily",
  crane_down: "Crane shot descending smoothly",
  fpv: "FPV drone shot flying fast and low through the scene, banking smoothly",
  crash_zoom_in: "Locked-off static shot on a tripod; the frame does not move",
  crash_zoom_out: "Locked-off static shot on a tripod; the frame does not move",
  dolly_zoom: "Slow, steady dolly push-in toward the subject",
  whip_pan: "Locked-off static shot on a tripod; the frame does not move",
  hyperlapse: "Hyperlapse: the camera glides steadily forward while clouds, light and people move fast",
  head_tracking: "Close follow shot tracking the subject's head, keeping the face steady in frame",
  bullet_time: "Bullet-time shot: the moment almost freezes while the camera arcs slowly around the subject",
  track_behind: "Tracking shot: the camera tracks with the subject from close behind, keeping pace with them (running speed when they run), handheld energy, foreground people passing close to the lens",
  track_beside: "Tracking shot: the camera tracks with the subject from beside them, keeping pace with them (running speed when they run), handheld energy, foreground people passing close to the lens",
  track_front: "Leading tracking shot: the camera moves backward in front of the subject, keeping pace with them (running speed when they run), handheld energy, foreground people passing close to the lens",
};
/** The big moves (restraint: at most one per 10 s of film). */
export const BIG_MOVES = CAMERA_PRESETS.filter((p) => CAMERA_LIBRARY[p].big);
export const isBigMove = (p: CameraPreset | undefined) => !!p && !!CAMERA_LIBRARY[p].big;
/** Restraint (Part 8): one big move per this many seconds of film. */
export const BIG_MOVE_EVERY_SEC = 10;
/** POST moves the editor applies to the clip itself (whip pan and hyperlapse reuse the transition and the speed change). */
export const POST_CAMERA = ["crash_zoom_in", "crash_zoom_out", "dolly_zoom", "handheld"] as const;
export type PostCamera = (typeof POST_CAMERA)[number];
export const isPostCamera = (p: string | undefined): p is PostCamera => (POST_CAMERA as readonly string[]).includes(p ?? "");
/** Hyperlapse = the Part 2 speed change at this speed (when the shot sets none). */
export const HYPERLAPSE_SPEED = 2;

/**
 * Compound moves (Part 8): up to 2 presets per shot when the engines allow: one generation move (WAN_CAM or PREMIUM)
 * plus one POST move (e.g. push_in + crash_zoom_in at the end), never two of the same side, never two big moves,
 * never "static" as one of two. Returns why not, or null.
 */
export function compoundProblem(a: CameraPreset, b: CameraPreset): string | null {
  if (a === b) return `the same move twice ("${a}")`;
  if (a === "static" || b === "static") return `"static" cannot be combined with another move`;
  const post = (p: CameraPreset) => CAMERA_LIBRARY[p].engine === "POST";
  if (post(a) === post(b)) return post(a) ? `two editor (POST) moves ("${a}" + "${b}"); one per shot` : `two generation moves ("${a}" + "${b}"); the camera makes one move per clip`;
  if (isBigMove(a) && isBigMove(b)) return `two big moves ("${a}" + "${b}"); one per shot`;
  return null;
}

/**
 * The moves a shot's clip is GENERATED with and the moves the editor adds. Pure. A POST move alone is generated with its
 * base wording (a crash zoom from a locked-off clip, a dolly zoom from a push-in).
 */
export function cameraSplit(spec: Pick<ResolvedSpec, "move" | "move2">): { generate: CameraPreset; post: CameraPreset[] } {
  const moves = [spec.move, ...(spec.move2 ? [spec.move2] : [])];
  const gen = moves.find((m) => CAMERA_LIBRARY[m].engine !== "POST");
  const post = moves.filter((m) => CAMERA_LIBRARY[m].engine === "POST");
  return { generate: gen ?? CAMERA_LIBRARY[post[0]!].base ?? "static", post };
}

/**
 * Wan2.2-Fun-Camera-Control (modal/frameloop_wancam.py) is used only with WAN_CAM_ENABLED=1; the worker also needs
 * MODAL_WANCAM_URL (apps/worker/src/generation/wanCamRoute.ts).
 */
export const wanCameraOn = (env: Record<string, string | undefined>) => env.WAN_CAM_ENABLED === "1";
/**
 * The moves the camera-control model makes (a WAN_CAM preset with a pose file). "static" is not one: a locked-off clip
 * is today's Wan with the static words (4 steps, cheaper than a 20-step camera clip). Keep in step with
 * modal/frameloop_wancam.py MOVES.
 */
export const WAN_CAM_MOVES = CAMERA_PRESETS.filter((p) => p !== "static" && CAMERA_LIBRARY[p].engine === "WAN_CAM" && !!CAMERA_LIBRARY[p].wanCam);
/**
 * How the generation makes a shot's camera move: the camera-control pose code when the model is on and the move has
 * one, else the camera words in the Wan prompt. Pure.
 */
export function generationCamera(spec: Pick<ResolvedSpec, "move" | "move2">, env: Record<string, string | undefined>): { mode: "camera_control"; preset: CameraPreset; code: string } | { mode: "words"; preset: CameraPreset; words: string } {
  const { generate } = cameraSplit(spec);
  const code = CAMERA_LIBRARY[generate].wanCam;
  if (wanCameraOn(env) && code && WAN_CAM_MOVES.includes(generate)) return { mode: "camera_control", preset: generate, code };
  return { mode: "words", preset: generate, words: WAN_MOVE[generate] };
}

/**
 * PREMIUM camera route (stub): FPV / orbit / bullet time on the HERO shot only, through a premium video model (Veo),
 * only with PREMIUM_CAMERA=1 AND Shayan's approval of the price for this film. Off otherwise: the shot is generated on
 * Wan with the move's words. Pure; nothing calls a premium provider yet.
 */
export function premiumRoute(spec: Pick<ResolvedSpec, "move" | "move2" | "hero">, opts: { env: Record<string, string | undefined>; approved?: boolean }): { route: "premium"; preset: CameraPreset } | { route: "wan"; reason?: string } {
  const p = [spec.move, spec.move2].find((m) => m && CAMERA_LIBRARY[m].engine === "PREMIUM");
  if (!p) return { route: "wan" };
  if (!spec.hero) return { route: "wan", reason: `${p}: premium moves are for the hero shot only; generated on Wan with camera words` };
  if (opts.env.PREMIUM_CAMERA !== "1") return { route: "wan", reason: `${p}: the premium camera route is off (PREMIUM_CAMERA); generated on Wan with camera words` };
  if (!opts.approved) return { route: "wan", reason: `${p}: the premium camera route needs an approved price for this film; generated on Wan with camera words` };
  return { route: "premium", preset: p };
}

export const SIZE_WORDS: Record<ShotSize, string> = {
  extreme_wide: "an extreme wide shot", wide: "a wide shot", medium_wide: "a medium-wide shot (head to knees)",
  medium: "a medium shot (head to waist)", close: "a close-up (head and shoulders)", extreme_close: "an extreme close-up",
};
const LENS_FOR: Record<ShotSize, number> = { extreme_wide: 24, wide: 35, medium_wide: 35, medium: 50, close: 85, extreme_close: 100 };

/** What a plan may say per shot (all optional; the planner writes them, resolveSpec fills the rest). */
export const ShotSpecSchema = z.object({
  size: z.enum(SHOT_SIZES).optional(),
  cameraHeight: z.enum(CAMERA_HEIGHTS).optional(),
  lensMm: z.number().int().min(12).max(200).optional(),
  third: z.enum(THIRDS).optional(), // where the main subject sits: left third, centre, right third
  facing: z.enum(SPEC_FACINGS).optional(),
  headroom: z.enum(HEADROOMS).optional(),
  move: z.enum(CAMERA_PRESETS).optional(),
  // Part 8 compound move: a second preset on the other engine (a generation move + an editor move; compoundProblem)
  move2: z.enum(CAMERA_PRESETS).optional(),
  time: z.string().max(80).optional(), // time of day; default: the place's light line
  lightChange: z.string().max(200).optional(), // how the light differs from the previous shot / moves during this one
  actionStart: z.string().max(400).optional(), // the state at the first instant (default firstFrame)
  actionEnd: z.string().max(400).optional(), // the state at the last instant (default endState)
  eyeLine: z.string().max(200).optional(), // what the person looks at (named), never the camera unless asked
  mood: z.string().max(120).optional(),
  negatives: z.array(z.string().min(1).max(80)).max(8).optional(), // what must not appear
  // Part 2 composition: a motif repeats, the layout varies (horizon height, third, leading lines)
  horizon: z.enum(HORIZONS).optional(),
  leadingLines: z.string().max(160).optional(), // what leads the eye to the subject ("the wet road", "a row of lamps")
  small: z.boolean().optional(), // the subject is small in the frame: at most 20% of the frame's height
  setDressing: z.string().max(300).optional(), // interiors: practicals switched on, furniture, small props
  // Shayan 2026-11-23: the subject's pose at the first instant ("lantern raised overhead"); two consecutive shots in one
  // place may not repeat it (default: derived from actionStart)
  pose: z.string().max(120).optional(),
  // the wardrobe lock's small states per character (hood up, glasses off, sleeves rolled, coat open); they carry over
  // to the next shots until a shot changes them (default: the character sheet, then the first shot's words)
  wardrobeState: z.array(z.object({ characterId: z.string().max(40), state: z.string().min(1).max(120) })).max(6).optional(),
  // Part 2 rhythm (the editor applies them): the on-screen length when shorter than the clip (acceleration down to
  // 0.5 s flash bursts, cut from a longer clip), a speed change (0.5 = half speed, 2 = double), a silence beat
  cutSec: z.number().min(FLASH_SEC).max(5).multipleOf(FLASH_SEC).optional(),
  speed: z.number().min(0.25).max(4).optional(),
  silence: z.boolean().optional(),
  // C7: how fast the action moves (calm / brisk / fast); default from the action words (intensityOf)
  intensity: z.enum(INTENSITIES).optional(),
  // action motion (docs/ACTION_MOTION_PLAN.md): the shot's fight / stunt beat and its planned contact (what touches what,
  // roughly when); the editor measures the real contact moment and cuts, ramps, effects and hit sound key off it
  beat: z.enum(ACTION_BEATS).optional(),
  contact: ContactPlanSchema.optional(),
  // ads gaps #2/#3: what this shot is in its scene's coverage (master, medium, close, reaction, insert; blocking.ts)
  coverage: z.enum(COVERAGE_ROLES).optional(),
  // ads gap #8: readable writing the story needs in this frame (a sign, a label, a screen, a title), exact words
  text: PlannedTextListSchema.optional(),
  // batch 2: what the place's background people do (none / passes / reacts to the main person); off unless planned
  crowd: z.enum(CROWD_MODES).optional(),
  // G (batch 2): what is behind the subject in this shot ("the bakery's striped awning and the tram stop"); consecutive
  // shots at one place vary it or the camera height (checkComposition)
  background: z.string().max(200).optional(),
  // E (batch 2): declared surreal elements (the concept's world rule / the script asks for the impossible)
  surreal: SurrealListSchema.optional(),
  // Part 3: how this shot hands over to the next one (default "cut")
  transitionOut: z.enum(TRANSITIONS).optional(),
  // WORKFLOWS_PLAN §4h (Phase 6d, set by code): this shot IS a segment of the user's real video (M1/M2, world A): its
  // keyframe is the segment's last frame and its clip the segment itself, cut by ffmpeg at $0; never generated
  realFootage: z.object({ assetId: z.string().min(1).max(40), assetKey: z.string().min(1).max(300), inSec: z.number().min(0), outSec: z.number().positive() }).optional(),
  // lip-sync stream (set by code): this shot's spoken line in the user's own recorded voice (voice/speech.ts)
  speech: ShotSpeechSchema.optional(),
  // gap #20 (set by code from the card's "Use my performance"): the user's own clip that drives this shot's character
  // (PERFORMANCE_TRANSFER=1; videoEditRoute.ts)
  performance: PerformanceClipSchema.optional(),
  wipe: z.enum(WIPE_STYLES).optional(), // object_wipe only: which template sweeps across
  // the edit lock: the spec fields the user edited on the card; they win over the script and the planner and a
  // re-plan never changes them (mergeUserEdits)
  userFields: z.array(z.string().max(40)).max(40).optional(),
});
export type ShotSpecInput = z.infer<typeof ShotSpecSchema>;

/** A continuity anchor (supervisor, 2026-11-22): a character's wardrobe or a key object, compiled into every prompt it applies to. */
export const AnchorSchema = z.object({
  text: z.string().min(1).max(200),
  characterId: z.string().max(40).optional(), // only shots with this person (none = every shot)
  subjectId: z.string().max(40).optional(), // only shots with this subject
});

/** The resolved spec: every field set. Stored on node params (spec) so the worker compiles from it. */
export const ResolvedSpecSchema = z.object({
  v: z.literal(2),
  shotId: z.string(),
  style: z.enum(PLAN_STYLES),
  look: z.enum(["ugc-phone", "brand-overcast", "brand-teal-orange", "brand-practical-dusk"]).optional(), // E3: the ad's look (set only on ads)
  styleBible: z.enum(STYLE_BIBLE_IDS).optional(), // gap #7: the film's style bible (plan.styleBible)
  // A2: life = the place's everyday background life (placeLife), set only when the place has it
  place: z.object({ id: z.string(), name: z.string(), description: z.string(), interior: z.boolean().optional(), crowd: z.boolean().optional(), life: LifeSchema.optional(), extras: z.array(z.string()).optional() }).nullable(),
  era: z.string().optional(), // F: the period (the place's own, else the film's), set only when planned
  time: z.string().optional(),
  light: z.string().optional(),
  lightChange: z.string().optional(),
  wardrobe: z.array(z.object({ characterId: z.string(), name: z.string(), outfit: z.string(), look: z.string(), state: z.string().optional() })),
  subjects: z.array(z.object({ id: z.string(), name: z.string(), description: z.string() })),
  anchors: z.array(z.string()),
  size: z.enum(SHOT_SIZES),
  angle: z.enum(["eye_level", "low", "high", "overhead"]),
  cameraHeight: z.enum(CAMERA_HEIGHTS),
  lensMm: z.number().int(),
  third: z.enum(THIRDS),
  facing: z.enum(SPEC_FACINGS),
  headroom: z.enum(HEADROOMS),
  move: z.enum(CAMERA_PRESETS),
  move2: z.enum(CAMERA_PRESETS).optional(), // Part 8 compound move (set only when the plan has one)
  intensity: z.enum(INTENSITIES), // C7: compiled into the Wan and Veo prompts (INTENSITY_WORDS)
  beat: z.enum(ACTION_BEATS).optional(), // action motion: set only when planned (older specs keep their hashes)
  contact: ContactPlanSchema.optional(),
  text: PlannedTextListSchema.optional(), // ads gap #8: the planned in-picture text (set only when planned)
  blocking: z.array(z.string()).optional(), // ads gaps #2/#3: the scene's blocking restated for this shot (set only when planned)
  crowd: z.enum(["passes", "reacts"]).optional(), // batch 2: the background people pass / react (set only when planned)
  background: z.string().optional(), // G: what is behind the subject (set only when planned)
  surreal: z.array(SurrealSchema).optional(), // E: declared surreal elements (set only when planned)
  moveText: z.string().optional(), // the user's own camera words: they win over the preset wording
  framingText: z.string().optional(),
  actionStart: z.string(),
  action: z.string(),
  actionEnd: z.string().optional(),
  eyeLine: z.string().optional(),
  cameraLook: z.boolean(), // the shot asks for a look into the lens
  mood: z.string().optional(),
  emotion: z.string().optional(),
  negatives: z.array(z.string()),
  scriptText: z.string().optional(),
  people: z.number().int(),
  // Part 2 (optional, set only when they apply, so older specs keep their hashes)
  horizon: z.enum(HORIZONS).optional(),
  leadingLines: z.string().optional(),
  subjectMaxPct: z.number().int().optional(), // "small in the frame": the subject's height, at most this % of the frame
  setDressing: z.string().optional(), // interiors: what dresses the room (lived-in unless the plan asks for an empty one)
  hero: z.boolean().optional(), // the film's one emotional close-up: 85 mm look, shallow depth of field, motivated light
  actionLater: z.string().optional(), // the script's words after the first instant (the change): video only, never the keyframe
  objectStates: z.array(z.object({ id: z.string(), name: z.string(), start: z.string(), reference: z.string().optional() })).optional(),
  held: z.array(z.string()).optional(), // objects a person holds at the first instant: a hand must visibly hold each
  pose: z.string().optional(), // the plan's own pose words (spec.pose), when set
  cutSec: z.number().optional(),
  speed: z.number().optional(),
  silence: z.boolean().optional(),
  transitionOut: z.enum(TRANSITIONS).optional(), // omitted = cut
  wipe: z.enum(WIPE_STYLES).optional(),
  transitionIn: z.enum(TRANSITIONS).optional(), // the previous shot's transitionOut (push_through / match_cut shape this shot's start)
  handover: z.string().optional(), // match_cut / push_through / world_swap: the previous shot's last instant this shot's first instant copies
  // portal film (world_swap): this shot's keyframe is an edit of shot `anchorFrom`'s keyframe; `anchorKeep` = what stays
  // exactly in place (the shared hero props first, then the shared people), everything else is this shot's world
  anchorFrom: z.string().optional(),
  anchorKeep: z.array(z.string()).optional(),
  // where each field came from: "user" (edited on the card: locked), "plan" (written by the planner), "script" (the
  // user's script), "derived" (code default)
  sources: z.record(z.string(), z.enum(["user", "plan", "script", "derived"])),
});
export type ResolvedSpec = z.infer<typeof ResolvedSpecSchema>;

const CAMERA_TO_SIZE: Record<string, ShotSize> = { wide: "wide", medium: "medium", close: "close", over_shoulder: "medium" };
const NEAR: ShotSize[] = ["medium", "close", "extreme_close"];
export const isNear = (s: ShotSize) => NEAR.includes(s);
export const isWideSize = (s: ShotSize) => s === "wide" || s === "extreme_wide" || s === "medium_wide";

/** The earliest match in text from a table (the first thing the text says wins). */
function first<T>(text: string, table: [RegExp, T][]): T | undefined {
  let best: { at: number; v: T } | undefined;
  for (const [re, v] of table) { const m = re.exec(text); if (m && (!best || m.index < best.at)) best = { at: m.index, v }; }
  return best?.v;
}
/** Sizes the user's words name, finest first ("extreme close-up" before "close-up"). */
export function sizeIn(text: string): ShotSize | undefined {
  return first<ShotSize>(text, [
    [/\bextreme[- ]close[- ]?ups?\b|\bECU\b|\bmacro\b/i, "extreme_close"],
    [/\bextreme[- ]wide\b|\bextreme long shot\b|\btiny in the frame\b/i, "extreme_wide"],
    [/\bmedium[- ]wide\b|\bfull[- ]shot\b|\bfull[- ]length\b|\bcowboy shot\b/i, "medium_wide"],
    [/\b(?<!extreme[- ])close[- ]?ups?\b|\bclose shot\b|\bclose on\b/i, "close"],
    [/\bmedium(?![- ]wide)(?:[- ](?:close|side|front|back|long))?[- ](?:shot|view|frame)\b|\bmid[- ]shot\b/i, "medium"],
    [/\b(?<!extreme[- ])wide[- ](?:shot|view|angle|frame)\b|\blong shot\b|\bestablishing shot\b|\bsmall in the frame\b/i, "wide"],
  ]);
}
/** The third of the frame the words put the subject in. */
export function thirdIn(text: string): Third | undefined {
  return first<Third>(text, [
    [/\bleft third\b|\b(?:on|in|at) the left (?:of|side of) (?:the )?frame\b|\bframe[- ]left\b|\bscreen[- ]left\b/i, "left"],
    [/\bright third\b|\b(?:on|in|at) the right (?:of|side of) (?:the )?frame\b|\bframe[- ]right\b|\bscreen[- ]right\b/i, "right"],
    [/\b(?:in the )?cent(?:re|er)(?: of the frame| frame)?\b/i, "centre"],
  ]);
}
/** The facing the words give: seen from behind, in profile toward the left/right, three-quarter, to camera. */
export function facingIn(text: string): SpecFacing | undefined {
  const side = /\b(?:in profile|profile|from the side|side(?:-on)? view|side profile)\b/i.test(text);
  const dir = /\b(?:turns?|looks?|faces?|facing|toward|towards|to)\s+(?:her |his |their )?(?:head\s+)?(?:toward |towards |to )?the (left|right)\b/i.exec(text);
  return first<SpecFacing>(text, [
    [/\b(?:seen )?from behind\b|\bback to (?:the )?camera\b|\bfacing away\b|\brear view\b|\bback view\b/i, "away"],
    [/\bthree-quarter view\b|\bthree-quarters? (?:profile|angle)\b/i, "three_quarter"],
    [/\b(?:in profile|profile|from the side|side(?:-on)? view|side profile)\b/i, side && dir ? (dir[1]!.toLowerCase() as "left" | "right") : "three_quarter"],
    [/\b(?:faces|facing|looks? (?:into|at)) (?:the )?(?:camera|lens)\b/i, "toward"],
  ]);
}

const HEIGHT_FOR: Record<string, (typeof CAMERA_HEIGHTS)[number]> = { eye_level: "eye", low: "knee", high: "high", overhead: "overhead" };

/**
 * D9: the camera words a script names, mapped to the Part 8 presets (first one named wins per side). Each pattern is
 * the cinematographer's phrase ("Crash zoom in.", "Dolly zoom.", "Tilt up", "Push in", "handheld", "orbit", "FPV").
 */
const SCRIPT_MOVES: [RegExp, CameraPreset][] = [
  [/\bcrash[- ]?zoom(?:s|ing)?\s+(?:out|back)\b/i, "crash_zoom_out"],
  [/\bcrash[- ]?zoom(?:s|ing)?\b(?!\s+(?:out|back)\b)/i, "crash_zoom_in"],
  [/\bdolly[- ]?zoom\b|\bvertigo (?:shot|effect|zoom)\b|\bzolly\b/i, "dolly_zoom"],
  [/\bwhip[- ]?pan(?:s|ning)?\b/i, "whip_pan"],
  [/\bhand[- ]?held\b|\bshaky[- ]?cam\b/i, "handheld"],
  [/\bhyper[- ]?lapse\b|\btime[- ]?lapse\b/i, "hyperlapse"],
  [/\bbullet[- ]?time\b/i, "bullet_time"],
  [/\bfpv\b|\bfirst[- ]person drone\b/i, "fpv"],
  [/\bhead[- ]tracking\b/i, "head_tracking"],
  // batch 2: action tracking (before the plain tracking shot)
  [/\b(?:follow(?:s|ing)?|track(?:s|ing)?)\s+(?:(?:him|her|them|the \w+)\s+)?(?:closely\s+)?from (?:close )?behind\b|\bchase[- ]cam\b/i, "track_behind"],
  [/\b(?:camera )?(?:lead(?:s|ing)?|backs? away) in front of\b|\bleading (?:tracking )?shot\b/i, "track_front"],
  [/\b(?:track(?:s|ing)?|run(?:s|ning)?) (?:right )?beside (?:him|her|them)\b|\bside[- ]on tracking\b/i, "track_beside"],
  [/\borbit(?:s|ing)?\b|\barc(?:s|ing)? (?:shot|around)\b|\b360[- ]degree (?:move|shot|orbit)\b/i, "orbit"],
  [/\bpush(?:es|ing)?[- ]in\b|\bdolly(?:ing)?[- ]in\b|(?<!crash[- ]?)\bzoom(?:s|ing)? in\b|\bslow push\b/i, "push_in"],
  [/\bpull(?:s|ing)?[- ](?:out|back)\b|\bdolly(?:ing)?[- ](?:out|back)\b|(?<!crash[- ]?)\bzoom(?:s|ing)? out\b/i, "pull_out"],
  [/\bpan(?:s|ning)?\s+(?:to (?:the )?)?left\b/i, "pan_left"],
  [/\bpan(?:s|ning)?\s+(?:to (?:the )?)?right\b/i, "pan_right"],
  [/\btilt(?:s|ing)?\s+up(?:wards?)?\b/i, "tilt_up"],
  [/\btilt(?:s|ing)?\s+down(?:wards?)?\b/i, "tilt_down"],
  [/\bcrane(?:s|ing)?\s+(?:shot\s+)?(?:up|rises|rising)\b|\bjib(?:s)? up\b|\bpedestal up\b/i, "crane_up"],
  [/\bcrane(?:s|ing)?\s+(?:shot\s+)?(?:down|descends|descending|lowers)\b|\bjib(?:s)? down\b|\bpedestal down\b/i, "crane_down"],
  [/\bdrone shot\b|\baerial (?:shot|view)\b/i, "drone"],
  [/\btracking shot\b|\btracks? (?:alongside|with)\b/i, "tracking"],
  [/\bstatic (?:shot|camera|frame)\b|\blocked[- ]off\b/i, "static"],
];
/** D9: "speed ramp" / "slow motion" in a script = the edit's slow motion (spec.speed 0.5); "fast motion" = 2. */
const SLOW = /\bspeed[- ]?ramp(?:s|ing)?\b(?!\s+(?:up|to (?:fast|double|normal)))|\bslow[- ]?(?:motion|mo)\b/i;
const FAST = /\bspeed[- ]?ramp(?:s|ing)?\s+(?:up|to (?:fast|double))\b|\bfast[- ]motion\b/i;

/**
 * D9: the camera move(s) a script's own words name: one generation move (move) and one editor (POST) move (move2), as
 * a compound move when compoundProblem allows; a POST move alone is the move. speed from "speed ramp" / "slow motion".
 * Pure; nothing named = {}.
 */
export function scriptedMove(text: string): { move?: CameraPreset; move2?: CameraPreset; speed?: number } {
  const hits = SCRIPT_MOVES.map(([re, p]) => ({ p, at: re.exec(text)?.index ?? -1 })).filter((h) => h.at >= 0).sort((a, b) => a.at - b.at);
  const gen = hits.find((h) => CAMERA_LIBRARY[h.p].engine !== "POST")?.p;
  const post = hits.find((h) => CAMERA_LIBRARY[h.p].engine === "POST")?.p;
  const speed = FAST.test(text) ? 2 : SLOW.test(text) ? 0.5 : undefined;
  const sp = speed !== undefined ? { speed } : {};
  if (gen && post && gen !== "static" && !compoundProblem(gen, post)) return { move: gen, move2: post, ...sp };
  // static + an editor move = the editor move alone (a crash zoom is cut from a locked-off clip); two big = the first
  const first = post && (gen === "static" || !gen) ? post : gen ?? post;
  return { ...(first ? { move: first } : {}), ...sp };
}

/** C7: action words that mean fast, energetic motion (a camera term like "crash zoom" is not action). */
const FAST_ACTION = /\b(run(?:s|ning)?|sprint(?:s|ing)?|dash(?:es|ing)?|rac(?:es|ing)|leap(?:s|ing|t)?|jump(?:s|ing)?|div(?:es|ing)|dives?|plunge(?:s|ing)?|drop(?:s|ping)? in|spin(?:s|ning)?|flip(?:s|ping)?|kick(?:s|ing)?|punch(?:es|ing)?|throw(?:s|ing)?|hurl(?:s|ing)?|explod(?:es|ing)|burst(?:s|ing)?|chas(?:es|ing)|skat(?:es|ing)|skateboard(?:s|ing)?|surf(?:s|ing)?|swerv(?:es|ing)|slam(?:s|ming)?|charg(?:es|ing)|rush(?:es|ing)?|whirl(?:s|ing)?|dart(?:s|ing)?|bolt(?:s|ing)?|lung(?:es|ing)|grind(?:s|ing)?|ollie|kickflip|tumbl(?:es|ing)|speed(?:s|ing)|zoom(?:s|ing) past|fast|quickly|rapidly|explosive(?:ly)?|frantic(?:ally)?)\b/i;
/** C7: purposeful, everyday-quick action. */
const BRISK_ACTION = /\b(walk(?:s|ing)?|strid(?:es|ing)|hurr(?:ies|ying|y)|climb(?:s|ing)?|step(?:s|ping)?|march(?:es|ing)?|cycl(?:es|ing)|rid(?:es|ing)|danc(?:es|ing)|wav(?:es|ing)|push(?:es|ing)?|pull(?:s|ing)?|grab(?:s|bing)?|swing(?:s|ing)?|jog(?:s|ging)?|paddl(?:es|ing)|hik(?:es|ing)|play(?:s|ing)?|carr(?:ies|ying)|chop(?:s|ping)?|stir(?:s|ring)?|typing|briskly|busy|bustl(?:es|ing))\b/i;
/** C7: a slow adverb overrides the verb ("spins slowly"). */
const CALM_ADVERB = /\b(slow(?:ly)?|gently|calmly|softly|lazily|peacefully|leisurely)\b/i;
/** C7: the action's intensity from its words: a slow adverb, then fast verbs, then brisk verbs; else calm. Pure. */
export function intensityOf(action: string): Intensity {
  const a = action.replace(/\b(?:crash[- ]?zoom|whip[- ]?pan|speed[- ]?ramp|slow[- ]?(?:motion|mo))\w*/gi, "");
  if (CALM_ADVERB.test(a)) return "calm";
  if (FAST_ACTION.test(a)) return "fast";
  if (BRISK_ACTION.test(a)) return "brisk";
  return "calm";
}
/** C7: the movement line the Wan and Veo prompts end with, per intensity. */
export const INTENSITY_WORDS: Record<Intensity, string> = {
  calm: "Slow, gentle, natural movement, realistic physics",
  brisk: "Brisk, purposeful, natural movement at an everyday pace, realistic physics",
  fast: "Fast, energetic movement, motion blur on fast-moving parts, realistic physics",
};

/** An older plan's cameraMove (+ its screen direction) as a preset. */
export function presetFor(move: string | undefined, direction?: string | null): CameraPreset {
  switch (move) {
    case "dolly_in": return "push_in";
    case "dolly_out": return "pull_out";
    case "pan": return direction === "rtl" ? "pan_left" : "pan_right";
    case "tilt": return "tilt_up";
    case "truck": case "tracking": return "tracking";
    case "orbit": case "helical": return "orbit";
    case "handheld": return "handheld";
    case "crane": case "pedestal": return "crane_up";
    case "drone": return "drone";
    default: return "static";
  }
}

/**
 * Part 2 item 4: an object's visible STATE (open / closed, lit / unlit, full / empty, folded / unfolded, switched on /
 * off, whole / broken). Red Umbrella (2026-11-23): the shot needed a CLOSED umbrella, its reference showed it open, and
 * the image model drew two umbrellas. Each state names its opposite; a state word counts only next to the object's noun.
 */
const STATES: [string, RegExp][] = [
  ["open", /\b(?:open(?:ed)?|unfurled)\b/i], ["closed", /\b(?:closed|shut|furled)\b/i],
  ["lit", /\b(?:lit|burning|glowing|aflame)\b/i], ["unlit", /\b(?:unlit|blown out|dark|cold)\b/i],
  ["full", /\b(?:full|filled)\b/i], ["empty", /\bempty\b/i],
  ["folded", /\bfolded\b/i], ["unfolded", /\b(?:unfolded|spread out)\b/i],
  ["switched on", /\b(?:switched on|turned on)\b/i], ["switched off", /\b(?:switched off|turned off)\b/i],
  ["whole", /\b(?:whole|intact|unbroken)\b/i], ["broken", /\b(?:broken|shattered|cracked)\b/i],
];
const OPPOSITE: Record<string, string> = { open: "closed", closed: "open", lit: "unlit", unlit: "lit", full: "empty", empty: "full", folded: "unfolded", unfolded: "folded", "switched on": "switched off", "switched off": "switched on", whole: "broken", broken: "whole" };
const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The object's noun: the last word of its name ("Red Umbrella" -> "umbrella"). */
const nounOf = (name: string) => (name.trim().split(/\s+/).at(-1) ?? name).toLowerCase().replace(/[^a-z-]/g, "");

/** The state the text gives the named object, or undefined: a state word within three words before or after its noun. */
export function objectStateIn(text: string, name: string): string | undefined {
  const noun = nounOf(name);
  if (!noun) return undefined;
  const near = new RegExp(`((?:\\S+\\s+){0,3})\\b${escapeRe(noun)}s?\\b((?:[\\s,]+\\S+){0,3})`, "gi");
  let best: { at: number; state: string } | undefined;
  for (const m of text.matchAll(near)) {
    // "it opens" is the change, not a state: only adjectives / participles count (STATES has no "opens")
    const window = `${m[1] ?? ""} ${(m[2] ?? "").split(/[.;!?]/)[0]}`;
    for (const [state, re] of STATES) {
      const hit = re.exec(window);
      if (hit && (!best || m.index! < best.at)) best = { at: m.index!, state };
    }
    if (best) break;
  }
  return best?.state;
}

/**
 * The object's start state differs from the state its reference shows (open umbrella reference, closed umbrella shot):
 * the reference image is NOT sent (the model would draw both), the object is described in words in its start state.
 */
export function stateConflict(referenceText: string, startText: string, name: string): { start: string; reference: string } | undefined {
  const start = objectStateIn(startText, name), reference = objectStateIn(referenceText, name);
  return start && reference && OPPOSITE[start] === reference ? { start, reference } : undefined;
}

/** The reference description rewritten to the start state ("an open red umbrella" -> "a closed red umbrella"). */
export function inState(description: string, name: string, c: { start: string; reference: string }): string {
  const re = STATES.find(([st]) => st === c.reference)![1];
  const noun = nounOf(name);
  // only the state word next to the noun changes
  return description.replace(new RegExp(`((?:\\S+\\s+){0,3})\\b${escapeRe(noun)}`, "i"), (m) => m.replace(re, c.start))
    .replace(new RegExp(`(\\b${escapeRe(noun)}s?\\b(?:[\\s,]+\\S+){0,3})`, "i"), (m) => m.replace(re, c.start))
    .replace(/\ban (?=closed|unlit|full|folded|unfolded|switched|whole|broken)/i, "a ").replace(/\ba (?=open|empty|unlit|unfolded)/i, "an ");
}

/** A change happens in this sentence: the action, not the first instant (opens, lights, pours, picks up, then, suddenly). */
const CHANGE = /\b(?:then|suddenly|opens|closes|shuts|lights|blows out|pours|fills|empties|folds|unfolds|picks up|puts (?:down|on|away)|lifts|raises|lowers|drops|throws|turns (?:on|off|round|around|to)|switches|starts|begins|breaks|tears|rips|unfurls|furls|reveals|appears|walks (?:off|away|out)|leaves)\b/i;

/**
 * Part 2 item 4: the script's words split into the first instant (the keyframe) and what changes later (video only).
 * "A man stands holding a closed umbrella. He opens it." -> start "A man stands holding a closed umbrella", later
 * "He opens it". The first sentence always stays; a later sentence or clause with a change verb starts the change.
 */
export function splitStartAndChange(text: string): { start: string; later?: string } {
  const parts = text.trim().split(/(?<=[.!?])\s+|,\s+(?=(?:and\s+)?then\b)|\s+and then\s+/i).map((t) => t.trim()).filter(Boolean);
  const i = parts.findIndex((t, k) => k > 0 && CHANGE.test(t));
  if (i <= 0) return { start: text.trim() };
  return { start: parts.slice(0, i).join(" "), later: parts.slice(i).join(" ") };
}

const TIME_OF_DAY = /\b(blue dusk|dawn|sunrise|morning|midday|noon|afternoon|golden hour|sunset|dusk|twilight|evening|night|midnight|blue hour)\b/i;

type PlanLike = Partial<Pick<ShotList, "characters" | "subjects" | "locations" | "anchors" | "style" | "beats" | "era" | "adLook" | "costumes" | "dialogue" | "blocking" | "styleBible">> & Pick<ShotList, "shots">;

/**
 * WORKFLOWS_PLAN §4g-6 (Phase 6c): a costume per world. From its first shot on (in film order), the character wears the
 * costume instead of their outfit; face, hair, build never change. Pure.
 */
export function costumeFor(list: PlanLike, shot: Shot, characterId: string): { outfit: string; footwear?: string } | undefined {
  const at = (id: string) => list.shots.find((s) => s.id === id)?.order ?? Infinity;
  const c = (list.costumes ?? []).filter((x) => x.characterId === characterId && at(x.fromShotId) <= shot.order).sort((a, b) => at(b.fromShotId) - at(a.fromShotId))[0];
  return c ? { outfit: c.outfit, ...(c.footwear ? { footwear: c.footwear } : {}) } : undefined;
}
/** §4g-5: the expression a talking shot's line is said with (from the real clip), as the shot's emotion. */
export function lineExpression(list: PlanLike, shot: Shot): string | undefined {
  return (list.dialogue ?? []).find((l) => l.shotId === shot.id && !l.voiceOver && l.expression)?.expression;
}

/**
 * Every field of a shot's spec, set: the planner's value, else the script's words (Script mode: the script wins over
 * the planner), else a default from the older fields. Deterministic: same plan, same spec.
 */
/**
 * A character's wardrobe STATE in one shot (Shayan 2026-11-23): what this shot's spec says, else the last earlier shot
 * that said it (states carry over), else the character sheet's (appearance.wardrobeState), else the outfit's own
 * words, else the first shot with this person (when only they are in it). "" when nothing is said. Pure.
 */
export function wardrobeStateFor(list: PlanLike, shot: Shot, c: { id: string; appearance: { outfit: string; accessories?: string[]; wardrobeState?: string } }): string {
  const ordered = [...list.shots].sort((a, b) => a.order - b.order);
  const own = (x: Shot) => x.spec?.wardrobeState?.find((w) => w.characterId === c.id)?.state;
  let states = wardrobeStatesIn(c.appearance.wardrobeState ?? "");
  if (!states.length) states = wardrobeStatesIn([c.appearance.outfit, ...(c.appearance.accessories ?? [])].join("; "));
  if (c.appearance.wardrobeState && !states.length) states = [c.appearance.wardrobeState];
  const first = ordered.find((x) => x.characterIds.length === 1 && x.characterIds[0] === c.id);
  if (first) states = mergeStates(states, wardrobeStatesIn(`${first.spec?.actionStart ?? first.firstFrame}`));
  for (const x of ordered) {
    const said = own(x);
    if (said) { const parsed = wardrobeStatesIn(said); states = parsed.length ? mergeStates(states, parsed) : mergeStates(states, [said]); }
    if (x.id === shot.id) break;
  }
  return states.join(", ");
}

export function resolveSpec(list: PlanLike, shot: Shot): ResolvedSpec {
  const s: ShotSpecInput = shot.spec ?? {};
  const src: Record<string, "user" | "plan" | "script" | "derived"> = {};
  const user = new Set(s.userFields ?? []);
  const pick = <T>(field: string, script: T | undefined, plan: T | undefined, derived: T): T => {
    // the edit lock: a field the user edited on the card wins over the script and the planner
    if (plan !== undefined && user.has(field)) { src[field] = "user"; return plan; }
    if (script !== undefined) { src[field] = "script"; return script; }
    if (plan !== undefined) { src[field] = "plan"; return plan; }
    src[field] = "derived"; return derived;
  };
  const script = shot.scriptText ?? "";
  const ordered = [...list.shots].sort((a, b) => a.order - b.order);
  const loc = (list.locations ?? []).find((l) => l.id === shot.locationId);
  const people = shot.characterIds.length;
  const text = `${shot.firstFrame} ${shot.action} ${shot.framingText ?? ""}`;
  const cameraLook = asksForCameraLook(`${script} ${text}`);
  // portal film: after a world_swap the framing (size, third, facing, camera height, lens, headroom, angle) is the
  // previous shot's, so the anchor object and the character stay where they are; a field edited on the card still wins
  const prevShot = ordered[ordered.findIndex((x) => x.id === shot.id) - 1];
  const anchorA = prevShot && isAnchorLocked(prevShot.spec?.transitionOut) ? resolveSpec(list, prevShot) : undefined;
  const fromA = <T>(field: string, value: T, a: T | undefined): T => {
    if (!anchorA || a === undefined || user.has(field)) return value;
    src[field] = "derived";
    return a;
  };

  const size = fromA("size", pick("size", script ? sizeIn(script) : undefined, s.size, sizeIn(shot.framingText ?? "") ?? CAMERA_TO_SIZE[shot.camera] ?? "medium"), anchorA?.size);
  const derivedFacing: SpecFacing = shot.facing === "camera" ? "toward" : shot.facing === "away" ? "away"
    : facingIn(shot.firstFrame) ?? (shot.direction === "ltr" ? "right" : shot.direction === "rtl" ? "left" : "three_quarter");
  // a turn reveal: the person has turned around (the props stay exactly as they are)
  const turned = anchorA && prevShot?.spec?.transitionOut === "turn_reveal";
  let facing = fromA("facing", pick("facing", script ? facingIn(script) : undefined, s.facing, derivedFacing), anchorA ? (turned && people > 0 ? TURNED_FACING[anchorA.facing] : anchorA.facing) : undefined);
  // the eye-line rule (moved here from the keyframe prompt, Ridge at Dawn s3): a person in a medium or close shot
  // turns three-quarter or profile unless the shot asks for a look into the lens
  if (people > 0 && isNear(size) && facing === "toward" && !cameraLook && !anchorA) { facing = "three_quarter"; src.facing = "derived"; }
  const third = fromA("third", pick("third", script ? thirdIn(script) : undefined, s.third, thirdIn(shot.firstFrame) ?? "centre"), anchorA?.third);
  const eyeTarget = people > 0 && !cameraLook ? (eyeLineFor(shot.firstFrame, shot.action) ?? "the action in front of them") : undefined;
  const eyeLine = people > 0 && !cameraLook ? pick("eyeLine", undefined, s.eyeLine, eyeTarget) : undefined;

  // light: the place's own light line; lightChange only when the plan says so (per shot, else per place after its first shot)
  const firstHere = ordered.find((x) => x.locationId === shot.locationId)?.id === shot.id;
  const lightChange = s.lightChange ?? (!firstHere ? loc?.lightChange : undefined);
  if (lightChange) src.lightChange = s.lightChange ? "plan" : "derived";
  const time = s.time ?? (script ? TIME_OF_DAY.exec(script)?.[0]?.toLowerCase() : undefined) ?? (loc?.light ? TIME_OF_DAY.exec(loc.light)?.[0]?.toLowerCase() : undefined);
  if (time) src.time = s.time ? "plan" : "derived";
  src.actionStart = s.actionStart ? (user.has("actionStart") ? "user" : "plan") : "derived"; // an edited FIRST INSTANT wins over the node's old first frame

  const chars = (list.characters ?? []).filter((c) => shot.characterIds.includes(c.id));
  const subjects = (list.subjects ?? []).filter((x) => shot.subjectIds.includes(x.id));
  const anchors = (list.anchors ?? [])
    .filter((a) => (!a.characterId || shot.characterIds.includes(a.characterId)) && (!a.subjectId || shot.subjectIds.includes(a.subjectId)))
    .map((a) => a.text);
  // derived negatives: an empty place stays empty (Desert Sunset sh6: the keyframe added a camel)
  // E: a declared surreal element may be a creature (a whale in the sky): an empty place then keeps only "people" out
  const negatives = [...(s.negatives ?? []), ...(people === 0 && subjects.length === 0 ? (s.surreal?.length ? ["people"] : ["people", "animals"]) : [])];
  const size0 = size;
  // Part 2 item 4: the keyframe shows the START; the script's later words (the change) go to the video only
  const split = script ? splitStartAndChange(script) : undefined;
  const actionStart = s.actionStart ?? shot.firstFrame;
  const startText = `${split?.start ?? ""} ${actionStart}`;
  // a hero object whose start state differs from its reference's (open reference, closed shot): words, not the image
  const objectStates = subjects.flatMap((x) => {
    const c = stateConflict(x.description, startText, x.name);
    return c ? [{ id: x.id, name: x.name, start: c.start, reference: c.reference }] : [];
  });
  // Part 2 item 3: "small in the frame" = the subject at most 20% of the frame's height (the plan's flag, the user's
  // words, an extreme wide, or a calm-wide wide shot of someone)
  const smallWords = /\b(?:small|tiny) in the frame\b|\btiny figure\b|\bdwarfed by\b/i.test(`${script} ${shot.framingText ?? ""} ${shot.firstFrame}`);
  const shown = people > 0 || subjects.length > 0;
  const small = shown && (s.small ?? (smallWords || size0 === "extreme_wide" || (list.style === "calm_wide" && size0 === "wide")));
  // Part 2 item 7: the film's one emotional close-up (calm wide: its only close-up; else a close-up on the payoff beat)
  const closeSizes = (x: Shot) => { const z = x.spec?.size ?? CAMERA_TO_SIZE[x.camera]; return z === "close" || z === "extreme_close"; };
  const isClose = size0 === "close" || size0 === "extreme_close";
  const closeUps = ordered.filter(closeSizes);
  const hero = isClose && shown && (list.style === "calm_wide" ? closeUps.length === 1 : closeUps.length === 1 && closeUps[0]!.id === shot.id && !!shot.beatId && list.beats?.find((b) => b.id === shot.beatId)?.kind === "payoff");
  // Part 2 item 6: an interior is dressed and lived-in unless the plan asks for an empty / derelict room
  const emptyRoom = /\b(?:empty|bare|derelict|abandoned|deserted|unfurnished|vacant|stripped)\b/i.test(`${loc?.description ?? ""} ${actionStart}`);
  const setDressing = loc?.interior === true ? (s.setDressing ?? (emptyRoom ? undefined : "lived-in and fully furnished: practical lamps switched on and glowing, furniture in place, small everyday props on the surfaces")) : s.setDressing;
  if (setDressing) src.setDressing = s.setDressing ? (user.has("setDressing") ? "user" : "plan") : "derived";
  // Part 3: what the previous shot hands over (a push-through or match cut shapes this shot's first instant)
  const prev = prevShot;
  const transitionIn = prev?.spec?.transitionOut && prev.spec.transitionOut !== "cut" ? prev.spec.transitionOut : undefined;
  // a world swap hands over the previous shot's last pose (its end, else its first instant: the pose holds still)
  const handover = (transitionIn === "match_cut" || transitionIn === "push_through") ? (prev!.spec?.actionEnd ?? prev!.endState)
    : anchorA ? (prev!.spec?.actionEnd ?? prev!.endState ?? (turned ? `${anchorA.wardrobe.map((w) => w.name).join(" and ") || "the person"} turned around` : anchorA.actionStart)) : undefined;
  const anchorKeep = anchorA && prev ? anchorKeepOf(list, prev, shot) : undefined;

  return {
    v: 2,
    shotId: shot.id,
    style: list.style ?? "default",
    // the preset's look (WORKFLOWS_PLAN Phase 2): the user's pick when the preset allows it (today: the ad looks)
    ...(() => { const look = workflowLook(list) as ResolvedSpec["look"]; return look ? { look } : {}; })(),
    ...(list.styleBible ? { styleBible: list.styleBible } : {}),
    place: loc ? { id: loc.id, name: loc.name, description: loc.description, ...(loc.interior !== undefined ? { interior: loc.interior } : {}), ...(loc.crowd ? { crowd: true } : {}), ...(() => { const life = placeLife(loc); return life ? { life } : {}; })(), ...(loc.extras?.length ? { extras: loc.extras } : {}) } : null,
    ...((loc?.era ?? list.era) ? { era: (loc?.era ?? list.era)! } : {}),
    ...(time ? { time } : {}),
    ...(loc?.light ? { light: loc.light } : {}),
    ...(lightChange ? { lightChange } : {}),
    wardrobe: chars.map((c) => { const st = wardrobeStateFor(list, shot, c); const cos = costumeFor(list, shot, c.id); return { characterId: c.id, name: c.name, outfit: [cos?.outfit ?? c.appearance.outfit, cos?.footwear ?? c.appearance.footwear, ...(c.appearance.accessories ?? [])].join("; "), look: `${c.name}: ${c.description} Face: ${c.appearance.face}. Hair: ${c.appearance.hair}. Build: ${c.appearance.build}.`, ...(st ? { state: st } : {}) }; }),
    subjects: subjects.map((x) => ({ id: x.id, name: x.name, description: x.description })),
    anchors,
    size,
    angle: anchorA ? anchorA.angle : shot.angle,
    cameraHeight: fromA("cameraHeight", pick("cameraHeight", undefined, s.cameraHeight, HEIGHT_FOR[shot.angle] ?? "eye"), anchorA?.cameraHeight),
    lensMm: fromA("lensMm", pick("lensMm", undefined, s.lensMm, hero ? 85 : LENS_FOR[size]), anchorA?.lensMm),
    third,
    facing,
    headroom: fromA("headroom", pick("headroom", undefined, s.headroom, size === "close" || size === "extreme_close" ? "tight" : isWideSize(size) && size !== "medium_wide" ? "generous" : "normal"), anchorA?.headroom),
    move: pick("move", undefined, s.move, presetFor(shot.cameraMove, shot.direction)),
    intensity: pick("intensity", undefined, s.intensity, intensityOf(shot.action)),
    ...(s.crowd && s.crowd !== "none" ? { crowd: s.crowd } : {}),
    ...(s.surreal?.length ? { surreal: s.surreal } : {}),
    ...(s.background ? { background: pick("background", undefined, s.background, s.background) } : {}),
    ...(s.move2 ? { move2: s.move2 } : {}),
    ...(shot.cameraMoveText ? { moveText: shot.cameraMoveText } : {}),
    ...(shot.framingText ? { framingText: shot.framingText } : {}),
    actionStart,
    action: shot.action,
    ...((s.actionEnd ?? shot.endState) ? { actionEnd: (s.actionEnd ?? shot.endState)! } : {}),
    ...(eyeLine ? { eyeLine } : {}),
    cameraLook,
    ...((s.mood ?? shot.emotion) ? { mood: (s.mood ?? shot.emotion)! } : {}),
    ...(shot.emotion ? { emotion: shot.emotion } : (() => { const e = lineExpression(list, shot); return e ? { emotion: e } : {}; })()),
    negatives: [...new Set(negatives)],
    ...(shot.scriptText ? { scriptText: shot.scriptText } : {}),
    people,
    ...(s.horizon ? { horizon: pick("horizon", undefined, s.horizon, "middle" as Horizon) } : {}),
    ...(s.leadingLines ? { leadingLines: s.leadingLines } : {}),
    ...(small ? { subjectMaxPct: SMALL_SUBJECT_MAX_PCT } : {}),
    ...(setDressing ? { setDressing } : {}),
    ...(hero ? { hero: true } : {}),
    ...(split?.later ? { actionLater: split.later } : {}),
    ...(objectStates.length ? { objectStates } : {}),
    ...(people > 0 && heldObjects(actionStart).length ? { held: heldObjects(actionStart) } : {}),
    ...(s.pose ? { pose: pick("pose", undefined, s.pose, s.pose) } : {}),
    ...(s.beat ? { beat: s.beat } : {}),
    ...(s.contact ? { contact: s.contact } : {}),
    ...(() => { const b = blockingLines(list, shot); return b.length ? { blocking: b } : {}; })(),
    ...(s.text?.length ? { text: s.text } : {}),
    ...(s.cutSec !== undefined ? { cutSec: s.cutSec } : {}),
    ...(s.speed !== undefined && s.speed !== 1 ? { speed: s.speed } : {}),
    ...(s.silence ? { silence: true } : {}),
    ...(s.transitionOut && s.transitionOut !== "cut" ? { transitionOut: s.transitionOut } : {}),
    ...(s.transitionOut === "object_wipe" ? { wipe: s.wipe ?? "page" } : {}),
    ...(transitionIn ? { transitionIn } : {}),
    ...(handover ? { handover } : {}),
    ...(anchorA ? { anchorFrom: anchorA.shotId, anchorKeep: anchorKeep ?? [] } : {}),
    sources: src,
  };
}

/**
 * Portal film: the keyframe pairs (plan ids, film order) where the next shot's keyframe is an EDIT of this shot's
 * keyframe: every anchor-locked transitionOut (world_swap) with a next shot. Pure.
 */
export function anchorLockedPairs(shots: Pick<Shot, "id" | "order" | "spec">[]): { from: string; to: string }[] {
  const o = [...shots].sort((a, b) => a.order - b.order);
  return o.flatMap((s, i) => (isAnchorLocked(s.spec?.transitionOut) && o[i + 1] ? [{ from: s.id, to: o[i + 1]!.id }] : []));
}

/**
 * Portal film: what stays exactly in place across a world swap from shot a to shot b: the hero props both shots show
 * (the door) first, then the people both shots show. Pure.
 */
export function anchorKeepOf(list: PlanLike, a: Shot, b: Shot): string[] {
  const subjects = (list.subjects ?? []).filter((x) => a.subjectIds.includes(x.id) && b.subjectIds.includes(x.id)).map((x) => x.name);
  const people = (list.characters ?? []).filter((c) => a.characterIds.includes(c.id) && b.characterIds.includes(c.id)).map((c) => c.name);
  return [...subjects, ...people];
}

/** A plan compiles its prompts from specs when it was planned as v2 (older plans keep their prompts and node hashes). */
export const usesSpec = (list: Pick<ShotList, "specVersion">) => list.specVersion === 2;

/**
 * Composition variety (Part B, Part 2 item 2): no two consecutive shots in the same place share size + third + facing
 * (the same picture twice). Across a cut to a new place a repeated framing is a MOTIF, not a copied layout: size + third
 * + facing + horizon may not all repeat (vary the horizon height, the third or the leading lines), unless the shot is
 * a planned match cut or the repeated field is locked on the card (the user edited it, or the script set it).
 */
export function checkComposition(list: PlanLike): string[] {
  const shots = [...list.shots].sort((a, b) => a.order - b.order);
  const errors: string[] = [];
  const locked = (r: ResolvedSpec, f: string) => r.sources[f] === "user" || r.sources[f] === "script";
  for (let i = 1; i < shots.length; i++) {
    const pa = shots[i - 1]!, pb = shots[i]!;
    // portal film: a world swap keeps the same picture on purpose (the anchor and the person stay in place)
    if (isAnchorLocked(pa.spec?.transitionOut)) continue;
    const samePlace = !!pb.locationId && pa.locationId === pb.locationId;
    const a = resolveSpec(list, pa), b = resolveSpec(list, pb);
    // Shayan 2026-11-23: variety covers the subject's POSE too (a raised lantern twice in a row, same place)
    if (samePlace && (pa.characterIds.length || pa.subjectIds.length) && !(b.sources.pose === "user")) {
      const ka = poseKey(a.actionStart, pa.spec?.pose), kb = poseKey(b.actionStart, pb.spec?.pose);
      if (ka && ka === kb) errors.push(`shots ${a.shotId} and ${b.shotId} follow each other in the same place with the same pose (${kb}); vary ${b.shotId}'s pose: change its "spec.actionStart" (another body position or gesture) or set "spec.pose"`);
    }
    // G (batch 2): inside one place, the next shot moves the camera: another height, or another side (what is behind the
    // subject changes): the same size, height and background twice in a row is the same picture of the place
    if (samePlace && (pa.characterIds.length || pa.subjectIds.length) && a.size === b.size && a.cameraHeight === b.cameraHeight && !locked(b, "cameraHeight") && !locked(b, "background")
      && (a.background ?? "").trim().toLowerCase() === (b.background ?? "").trim().toLowerCase()) {
      errors.push(`shots ${a.shotId} and ${b.shotId} follow each other in the same place with the same size, camera height (${b.cameraHeight}) and background${b.background ? ` (${b.background})` : ""}; move the camera for ${b.shotId}: change "spec.cameraHeight", or shoot from another side and write what is now behind the subject in "spec.background" (another part of the place)`);
    }
    if (!(a.size === b.size && a.third === b.third && a.facing === b.facing)) continue;
    if (["size", "third", "facing"].some((f) => locked(b, f))) continue;
    if (samePlace) {
      errors.push(`shots ${a.shotId} and ${b.shotId} follow each other with the same composition (size ${b.size}, subject in the ${b.third} third, facing ${b.facing}); change ${b.shotId}'s "spec.size", "spec.third" or "spec.facing"`);
    } else if (!pb.locationId || !pa.locationId) {
      continue;
    } else if (a.transitionOut !== "match_cut" && !isAnchorLocked(a.transitionOut) && (a.horizon ?? "middle") === (b.horizon ?? "middle") && !locked(b, "horizon")) {
      errors.push(`shots ${a.shotId} and ${b.shotId} repeat the same layout in a new place (size ${b.size}, ${b.third} third, facing ${b.facing}, horizon ${b.horizon ?? "middle"}); keep the motif but vary the layout: set ${b.shotId}'s "spec.horizon" (low / middle / high), move the subject to another third, or give it "spec.leadingLines"; or make ${a.shotId} a "match_cut" ("spec.transitionOut")`);
    }
  }
  return errors;
}

/**
 * Screen direction within a place (Part B): the main subject faces the same way (screen-left or screen-right) in
 * every shot at one place, unless turning round is that shot's action (change.kind "action").
 */
export function checkScreenFacing(list: PlanLike): string[] {
  const errors: string[] = [];
  const shots = [...list.shots].sort((a, b) => a.order - b.order);
  const firstWay = new Map<string, { shotId: string; way: "left" | "right" }>();
  for (const shot of shots) {
    if (!shot.locationId || (!shot.characterIds.length && !shot.subjectIds.length)) continue;
    // a blocked scene is covered from both sides of its people: screen direction is per person there (checkSceneAxis)
    if (blockingFor(list, shot)) continue;
    const r = resolveSpec(list, shot);
    if (r.facing !== "left" && r.facing !== "right") continue;
    const set = firstWay.get(shot.locationId);
    if (!set) { firstWay.set(shot.locationId, { shotId: shot.id, way: r.facing }); continue; }
    // back-to-back shots moving opposite ways ("direction") are already reported by checkContinuity's direction check
    const prev = shots[shots.indexOf(shot) - 1];
    const reported = prev?.id === set.shotId && prev.locationId === shot.locationId && ((prev.direction === "ltr" && shot.direction === "rtl") || (prev.direction === "rtl" && shot.direction === "ltr"));
    const swapped = isAnchorLocked(shots[shots.indexOf(shot) - 1]?.spec?.transitionOut); // portal film: framing copied from the shot before
    if (set.way !== r.facing && shot.change?.kind !== "action" && !reported && !swapped) {
      errors.push(`shot ${shot.id} faces ${r.facing} but shot ${set.shotId} in the same place (${shot.locationId}) faces ${set.way}; keep one screen direction in a place (set ${shot.id} "spec.facing" to "${set.way}"), or make turning round the action of ${shot.id} (change.kind "action")`);
    }
  }
  return errors;
}

/**
 * Gap #15 (scene coverage): the 180-degree rule inside a blocked scene. A scene shot from many angles keeps the camera
 * on one side of the line between its people, so:
 * - each person faces the same screen direction (left / right) in every single of the scene (a shot showing only them),
 *   unless turning round is that shot's action (change.kind "action");
 * - two people who look at each other (the map's eye lines) face OPPOSITE screen directions in their singles (shot /
 *   reverse shot: she looks screen-right, he looks screen-left), else they seem to look the same way, past each other.
 * Three-quarter / toward / away facings have no screen side and are not checked. A facing the user set is never reported.
 * (checkScreenFacing's one-direction-per-place rule would be wrong here: a reverse shot faces the other way.) Pure.
 */
export function checkSceneAxis(list: PlanLike): string[] {
  if (!list.blocking?.length) return [];
  const errors: string[] = [];
  const shots = [...list.shots].sort((a, b) => a.order - b.order);
  const names = new Map((list.characters ?? []).map((c) => [c.id, c.name]));
  const name = (id: string) => names.get(id) ?? id;
  const opp = (w: "left" | "right") => (w === "left" ? "right" : "left");
  for (const b of list.blocking) {
    const where = `scene ${b.locationId}${b.scene !== undefined ? ` (scene ${b.scene})` : ""}`;
    const way = new Map<string, { shotId: string; way: "left" | "right"; user: boolean }>();
    for (const s of shots) {
      if (s.characterIds.length !== 1 || blockingFor(list, s) !== b) continue;
      const r = resolveSpec(list, s);
      if (r.facing !== "left" && r.facing !== "right") continue;
      const who = s.characterIds[0]!;
      const user = r.sources.facing === "user" || r.sources.facing === "script";
      const first = way.get(who);
      if (!first) { way.set(who, { shotId: s.id, way: r.facing, user }); continue; }
      if (first.way !== r.facing && s.change?.kind !== "action" && !user) {
        errors.push(`shot ${s.id} has ${name(who)} facing screen-${r.facing}, but shot ${first.shotId} of ${where} has them facing screen-${first.way}; keep the camera on one side of the line (the 180-degree rule): ${name(who)} faces screen-${first.way} in every angle of this scene (set ${s.id} "spec.facing" to "${first.way}"), unless turning round is the shot's action (change.kind "action")`);
      }
    }
    const done = new Set<string>();
    for (const e of b.eyeLines) {
      const pair = [e.from, e.to].sort().join("|");
      const a = way.get(e.from), t = way.get(e.to);
      if (!a || !t || e.from === e.to || done.has(pair)) continue;
      done.add(pair);
      if (a.way !== t.way || (a.user && t.user)) continue;
      const [fix, keep, fixId, keepId] = t.user ? [a, t, e.from, e.to] : [t, a, e.to, e.from];
      errors.push(`shot ${fix.shotId} has ${name(fixId)} facing screen-${fix.way}, the same way as ${name(keepId)} in shot ${keep.shotId}, but they look at each other in ${where}; in shot / reverse shot their eye lines meet: ${name(keepId)} faces screen-${keep.way}, so ${name(fixId)} faces screen-${opp(keep.way)} (set ${fix.shotId} "spec.facing" to "${opp(keep.way)}")`);
    }
  }
  return errors;
}

/**
 * Planner style "calm wide" (supervisor, 2026-11-22; off unless picked): mostly wide, locked-off shots with the
 * subject small, and exactly ONE close-up, the emotional hero shot.
 */
export function checkCalmWide(list: PlanLike): string[] {
  if (list.style !== "calm_wide") return [];
  const specs = [...list.shots].sort((a, b) => a.order - b.order).map((s) => resolveSpec(list, s));
  const errors: string[] = [];
  const close = specs.filter((s) => s.size === "close" || s.size === "extreme_close");
  if (close.length !== 1) errors.push(`calm wide style: exactly ONE close-up, the emotional hero shot (got ${close.length}${close.length ? `: ${close.map((s) => s.shotId).join(", ")}` : ""}); every other shot is wide or extreme wide`);
  const notWide = specs.filter((s) => !close.includes(s) && !isWideSize(s.size));
  if (notWide.length > Math.floor(specs.length / 4)) errors.push(`calm wide style: mostly wide shots, the subject small in the frame; make ${notWide.map((s) => s.shotId).join(", ")} wide or extreme wide ("spec.size")`);
  const moving = specs.filter((s) => s.move !== "static" && s.move !== "push_in" && s.move !== "pull_out" && !s.moveText);
  if (moving.length) errors.push(`calm wide style: the camera is locked off ("spec.move": "static", at most a slow push_in or pull_out); change ${moving.map((s) => s.shotId).join(", ")}`);
  return errors;
}

/**
 * The edit lock (Shayan 2026-11-23: what he edits on a card wins and stays fixed). Pure. A card edit sets the field and
 * records it in spec.userFields; clearing a field ("auto") releases it.
 */
export function withUserEdit<K extends keyof ShotSpecInput>(spec: ShotSpecInput | undefined, field: K, value: ShotSpecInput[K] | "" | undefined): ShotSpecInput | undefined {
  const next = { ...(spec ?? {}) } as Record<string, unknown>;
  const fields = new Set(spec?.userFields ?? []);
  if (value === "" || value === undefined || (Array.isArray(value) && value.length === 0)) { delete next[field]; fields.delete(field); }
  else { next[field] = value; fields.add(field); }
  if (fields.size) next.userFields = [...fields].sort(); else delete next.userFields;
  return Object.keys(next).length ? (next as ShotSpecInput) : undefined;
}

/**
 * A re-plan only fills what the user left empty: every field in a shot's spec.userFields keeps the user's value (shots
 * matched by id; a shot the re-plan removed is gone). Pure.
 */
export function mergeUserEdits<T extends Pick<ShotList, "shots">>(previous: Pick<ShotList, "shots"> | undefined, next: T): T {
  if (!previous) return next;
  const before = new Map(previous.shots.map((s) => [s.id, s.spec]));
  return {
    ...next,
    shots: next.shots.map((shot) => {
      const old = before.get(shot.id);
      if (!old?.userFields?.length) return shot;
      const kept = Object.fromEntries(old.userFields.filter((f) => f in old).map((f) => [f, (old as Record<string, unknown>)[f]]));
      return { ...shot, spec: { ...(shot.spec ?? {}), ...kept, userFields: old.userFields } };
    }),
  };
}

/**
 * Part 3 planning checks: a transition needs a next shot; a match cut lands in a different place with the same pose
 * and position (B's start copies A's end: same third and size); a push-through pushes in and names what it pushes into.
 */
export function checkTransitions(list: PlanLike): string[] {
  const shots = [...list.shots].sort((a, b) => a.order - b.order);
  const errors: string[] = [];
  for (const [i, a] of shots.entries()) {
    const t = a.spec?.transitionOut;
    if (!t || t === "cut") continue;
    const b = shots[i + 1];
    if (!b) { errors.push(`shot ${a.id} is the last shot but has "spec.transitionOut": "${t}"; a transition needs a next shot: remove it`); continue; }
    const end = a.spec?.actionEnd ?? a.endState;
    if (t === "match_cut") {
      if (!end) errors.push(`shot ${a.id} match-cuts to ${b.id} but has no end pose: write ${a.id}'s "spec.actionEnd" (the pose and shape it ends on)`);
      if (a.locationId && a.locationId === b.locationId) errors.push(`shot ${a.id} match-cuts to ${b.id} in the same place; a match cut joins two different worlds: give ${b.id} another place or use a plain cut`);
      const ra = resolveSpec(list, a), rb = resolveSpec(list, b);
      if (ra.third !== rb.third || ra.size !== rb.size) errors.push(`shot ${a.id} match-cuts to ${b.id}: ${b.id} starts in ${a.id}'s end pose and shape, at the same size and in the same third (set ${b.id} "spec.size": "${ra.size}" and "spec.third": "${ra.third}", and copy the pose into its firstFrame)`);
    }
    if (isAnchorLocked(t)) errors.push(...anchorLockProblems(list, a, b, t));
    if (t === "push_through") {
      const ra = resolveSpec(list, a);
      if (ra.move !== "push_in" && !ra.moveText) errors.push(`shot ${a.id} pushes through into ${b.id}: its camera pushes in ("spec.move": "push_in")`);
      if (!end) errors.push(`shot ${a.id} pushes through into ${b.id}: name the object the camera pushes into in "spec.actionEnd" (it fills the frame)`);
    }
  }
  return errors;
}

/**
 * Portal film checks (world_swap): the next shot keeps the anchor (a hero prop and/or a person both shots show) and is
 * in another world (another place, or the same place with a planned light change or surreal elements); this shot's
 * camera is locked off (a moving camera would carry the anchor away from where the next keyframe puts it); a framing
 * field the user locked on the next shot to another value than this shot's breaks the lock.
 */
function anchorLockProblems(list: PlanLike, a: Shot, b: Shot, t: Transition): string[] {
  const errors: string[] = [];
  const keep = anchorKeepOf(list, a, b);
  if (!keep.length) errors.push(`shot ${a.id} ${t === "world_swap" ? "world-swaps" : "turns"} into ${b.id} but they share no anchor: the anchor object (a hero prop in "subjects") and/or the person stay in both shots: put the same subjectIds / characterIds on ${b.id}`);
  if (t === "turn_reveal" && !TURN_AROUND.test(`${a.spec?.actionEnd ?? ""} ${a.endState ?? ""} ${a.action} ${a.scriptText ?? ""}`)) errors.push(`shot ${a.id} turn-reveals into ${b.id}: it ends with the person turning around: write it in ${a.id}'s "action" and "spec.actionEnd" ("she turns around")`);
  if (t === "turn_reveal" && !a.characterIds.some((c) => b.characterIds.includes(c))) errors.push(`shot ${a.id} turn-reveals into ${b.id}: the same person turns around in both: put ${a.id}'s characterIds on ${b.id}`);
  const otherWorld = (!!a.locationId && !!b.locationId && a.locationId !== b.locationId) || !!b.spec?.lightChange || !!b.spec?.surreal?.length;
  if (!otherWorld) errors.push(`shot ${a.id} ${t === "world_swap" ? "world-swaps" : "turns"} into ${b.id} in the same world: only the world around the anchor changes, so give ${b.id} another location (or a "spec.lightChange" / "spec.surreal")`);
  const ra = resolveSpec(list, a);
  if (ra.move !== "static" && !ra.moveText && !a.spec?.userFields?.includes("move")) errors.push(`shot ${a.id} ${t === "world_swap" ? "world-swaps" : "turns"} into ${b.id}: its camera is locked off so the anchor stays in place ("spec.move": "static")`);
  const rb = resolveSpec(list, b);
  for (const f of ["size", "third", "facing", "cameraHeight", "lensMm"] as const) {
    if (rb.sources[f] === "user" && rb[f] !== ra[f] && !(f === "facing" && t !== "world_swap")) errors.push(`shot ${b.id} follows ${t === "world_swap" ? "a world swap" : "a turn reveal"} from ${a.id} but its "spec.${f}" is locked to ${rb[f]} (${a.id}: ${ra[f]}); the anchor stays in place only with ${a.id}'s framing: clear ${b.id}'s ${f} or use a plain cut`);
  }
  return errors;
}

/**
 * Part 8 camera checks (the planner's repair loop):
 * - a compound move (spec.move2) pairs a generation move with an editor move (compoundProblem);
 * - restraint: at most one BIG move (crash zoom, dolly zoom, FPV, bullet time) per 10 s of film, and two big moves at
 *   least 10 s apart (shot start times from the planned lengths; on-screen cutSec counts). A move the user set on the
 *   card is never reported (the edit lock).
 */
export function checkCameraMoves(list: PlanLike): string[] {
  const shots = [...list.shots].sort((a, b) => a.order - b.order);
  const errors: string[] = [];
  // the edit lock: a move the user set on the card, or (D9) the move the script's own words name
  const user = (s: Shot, f: string) => !!s.spec?.userFields?.includes(f) || (!!s.scriptText && (scriptedMove(s.scriptText) as Record<string, unknown>)[f] === (s.spec as Record<string, unknown> | undefined)?.[f]);
  for (const s of shots) {
    const a = s.spec?.move, b = s.spec?.move2;
    if (!b) continue;
    const why = compoundProblem(a ?? "static", b);
    if (why && !user(s, "move2")) errors.push(`shot ${s.id} combines "spec.move" "${a ?? "static"}" with "spec.move2" "${b}": ${why}. A compound move is one camera move (push_in, pan, tilt, crane, orbit ...) plus one editor move (crash_zoom_in/out, dolly_zoom, handheld, whip_pan, hyperlapse); remove "spec.move2" or change it`);
  }
  let at = 0;
  const big: { shot: Shot; sec: number; move: CameraPreset; locked: boolean }[] = [];
  for (const s of shots) {
    const m = [s.spec?.move, s.spec?.move2].find((x) => isBigMove(x));
    if (m) big.push({ shot: s, sec: at, move: m, locked: user(s, s.spec?.move === m ? "move" : "move2") });
    at += s.spec?.cutSec ?? s.durationSec;
  }
  const allowed = Math.max(1, Math.floor(at / BIG_MOVE_EVERY_SEC));
  if (big.length > allowed && big.some((x) => !x.locked)) {
    errors.push(`the film has ${big.length} big camera moves (${big.map((x) => `${x.shot.id} ${x.move}`).join(", ")}) in ${Math.round(at)} s; at most ${allowed} (one per ${BIG_MOVE_EVERY_SEC} s): keep the one on the emotional peak and give the others a calm move (static, push_in, pan)`);
    return errors;
  }
  for (let i = 1; i < big.length; i++) {
    const p = big[i - 1]!, q = big[i]!;
    if (q.sec - p.sec < BIG_MOVE_EVERY_SEC && !(p.locked && q.locked)) errors.push(`shots ${p.shot.id} (${p.move}) and ${q.shot.id} (${q.move}) put two big camera moves ${Math.round((q.sec - p.sec) * 10) / 10} s apart; big moves are at least ${BIG_MOVE_EVERY_SEC} s apart: keep the one on the emotional peak and give the other a calm move`);
  }
  return errors;
}

/** Part 8 social format: vertical, at most this long, a hook within the first 2 s. */
export const SOCIAL_MAX_SEC = 35;
export const SOCIAL_HOOK_SEC = 2;
/**
 * The social format's checks (style "social"): a hook in the first 2 s (a cold open, or shot 1 cut to 2 s or less:
 * a pattern interrupt), text overlays only on shots of the plan, at most 35 s (when lengths are set).
 */
export function checkSocial(list: PlanLike & Partial<Pick<ShotList, "coldOpen" | "overlays">>, opts: { durations?: boolean } = {}): string[] {
  if (list.style !== "social") return [];
  const shots = [...list.shots].sort((a, b) => a.order - b.order);
  const errors: string[] = [];
  const first = shots[0];
  if (first && !list.coldOpen && !((first.spec?.cutSec ?? Infinity) <= SOCIAL_HOOK_SEC)) errors.push(`social format: hook the viewer in the first ${SOCIAL_HOOK_SEC} s: give shot ${first.id} "spec.cutSec" of ${SOCIAL_HOOK_SEC} or less (a striking pattern-interrupt image), or set "coldOpen" to a later, striking shot`);
  const ids = new Set(shots.map((s) => s.id));
  for (const o of list.overlays ?? []) if (!ids.has(o.shotId)) errors.push(`"overlays" names shot "${o.shotId}", which is not a shot id; put the text on a shot of the plan or remove it`);
  const total = shots.reduce((t, s) => t + (s.spec?.cutSec ?? s.durationSec), 0);
  if (opts.durations !== false && total > SOCIAL_MAX_SEC) errors.push(`social format: the film is ${total} s; at most ${SOCIAL_MAX_SEC} s`);
  return errors;
}

/** Part 3 morph: a generated bridge is 1-2 s long. */
export const MORPH_BRIDGE_SEC = 1.5;
/** Portal film: a world swap's bridge is 2-4 s (the world transforms around the still anchor). */
export const WORLD_SWAP_BRIDGE_SEC = 3;
export const WORLD_SWAP_BRIDGE_MAX_SEC = 4;
/** The transitions made with a generated bridge clip (A's last frame -> B's first frame). */
export const BRIDGED_TRANSITIONS = ["morph", "world_swap"] as const;
export type BridgeKind = (typeof BRIDGED_TRANSITIONS)[number];
export const isBridged = (t: string | undefined): t is BridgeKind => !!t && (BRIDGED_TRANSITIONS as readonly string[]).includes(t);
/** The longest a bridge stays on screen (the editor trims a longer clip: Veo makes 4 s). */
export const bridgeMaxSec = (kind: BridgeKind | undefined) => (kind === "world_swap" ? WORLD_SWAP_BRIDGE_MAX_SEC : 2);
/** Part 3 morph bridges are made only with MORPH_BRIDGES=1 (off: Wan first-last-frame is NOT deployed; the edit cuts hard). */
export const morphBridgesOn = (env: Record<string, string | undefined>) => env.MORPH_BRIDGES === "1";
/**
 * Which engine makes the bridges (portal film item 3): PREMIUM_VIDEO=all -> Veo 3.1 first + last frame (the worker
 * falls back to Wan FLF once on a Veo failure); else MORPH_BRIDGES=1 -> Wan first-last-frame; else none (the edit
 * cuts hard: a world swap on the beat). Pure.
 */
export function bridgeEngine(env: Record<string, string | undefined>): "veo" | "wan" | undefined {
  if (env.PREMIUM_VIDEO === "all") return "veo";
  return morphBridgesOn(env) ? "wan" : undefined;
}
/** The bridges a plan asks for: every morph / world swap with a next shot (plan ids, in film order). Pure. */
export function morphBridges(list: Pick<ShotList, "shots">): { from: string; to: string; sec: number; kind: BridgeKind }[] {
  const shots = [...list.shots].sort((a, b) => a.order - b.order);
  return shots.flatMap((s, i) => {
    const t = s.spec?.transitionOut;
    return isBridged(t) && shots[i + 1] ? [{ from: s.id, to: shots[i + 1]!.id, sec: t === "world_swap" ? WORLD_SWAP_BRIDGE_SEC : MORPH_BRIDGE_SEC, kind: t }] : [];
  });
}

/**
 * The bridge clip's prompt (first + last frame). A world swap: the world around the still anchor transforms into the
 * next shot's world; a morph: one continuous transformation. Pure.
 */
export function bridgePrompt(list: PlanLike, from: string, to: string, kind: BridgeKind): string {
  const a = list.shots.find((s) => s.id === from), b = list.shots.find((s) => s.id === to);
  if (!a || !b) return "A smooth, continuous transformation from the first frame into the last frame";
  const rb = resolveSpec(list, b);
  const world = rb.place ? `${rb.place.name}: ${rb.place.description.trim().replace(/[.\s]+$/, "")}` : "the next place";
  if (kind === "world_swap") {
    const keep = anchorKeepOf(list, a, b);
    const who = keep.length < 2 ? (keep[0] ?? "the subject") : `${keep.slice(0, -1).join(", ")} and ${keep[keep.length - 1]}`;
    return [`The world around ${who} transforms smoothly into ${world}${rb.light ? `, ${rb.light.trim().replace(/[.\s]+$/, "")}` : ""}`,
      `${who.replace(/^./, (c) => c.toUpperCase())} stay still, exactly where they are in the frame`,
      "The camera does not move. One continuous shot, no cut. Live-action footage, realistic light"].join(". ") + ".";
  }
  return `A smooth, continuous transformation from the first frame into the last frame, into ${world}. One continuous shot, no cut. Live-action footage, realistic light.`;
}
