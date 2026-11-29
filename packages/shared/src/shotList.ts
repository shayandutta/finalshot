import { STYLE_BIBLE_IDS } from "./style/bibles";
import { AD_LOOKS, checkAd } from "./adMode";
import { checkAction } from "./action";
import { z } from "zod";
import { asksForCameraLook } from "./continuity";
import { isPublicPlace, saysAlone, verbInText } from "./words";
import { CAMERA_MOVES, CAMERAS } from "./nodeTypes";
import { ConceptSchema } from "./concept";
import { CreativeSchema } from "./creative";
import { BlockingSchema, checkBlocking } from "./blocking";
import { checkPlannedText } from "./inPictureText";
import { TitleCardSchema } from "./titleCard";
import { PlanGraphics } from "./motionGraphics";
import { EraSchema, ExtrasSchema, LifeSchema } from "./world";
import { AnchorSchema, checkCalmWide, checkCameraMoves, checkComposition, checkSceneAxis, checkScreenFacing, checkSocial, checkTransitions, PLAN_STYLES, ShotSpecSchema } from "./shotSpec";
import { checksFor } from "./workflows/index";
import { checkTransition } from "./transitionFilm";
import { DialogueSchema } from "./voice/dialogue";
import { AiVoiceSchema } from "./voice/aiVoiceSchema";
import { PlacePackSchema } from "./places/types";
import { WORKFLOW_IDS } from "./workflows/types";
import { RefVideoPlanSchema } from "./falRefsSchema";

/** Quickstart output (SPEC §6.2): what the LLM must return for a script. */
const Entity = z.object({
  id: z.string().min(1).max(40),
  name: z.string().min(1).max(80),
  description: z.string().min(1).max(600),
});

/**
 * A character's locked look. Written once by the planner and reused, word for
 * word, in every keyframe and video prompt; shot actions may not contradict it.
 */
export const AppearanceSchema = z.object({
  face: z.string().min(1).max(200),
  hair: z.string().min(1).max(200),
  build: z.string().min(1).max(200),
  outfit: z.string().min(1).max(300), // exact clothes, colours included
  footwear: z.string().min(1).max(120), // "barefoot" if none
  // things the person always wears or carries that must never disappear (glasses, a red scarf, a watch)
  accessories: z.array(z.string().min(1).max(80)).max(5).default([]),
  // small wardrobe states the lock holds (Shayan 2026-11-23): "hood up, glasses on, sleeves rolled up, coat open"
  wardrobeState: z.string().max(120).optional(),
});
export type Appearance = z.infer<typeof AppearanceSchema>;

const Character = Entity.extend({ appearance: AppearanceSchema });

/**
 * Something that isn't a person but must look the same wherever it appears: an animal, a product,
 * a vehicle, an object. Films may have no people at all (a perfume bottle, a dog on a beach).
 */
const Subject = Entity.extend({
  kind: z.enum(["animal", "product", "vehicle", "object"]),
  // characters riding / carried by this animal or vehicle for the film (a rider on a camel): a pair lock,
  // every wide or medium shot that shows one shows both unless the action separates them (they dismount)
  carries: z.array(z.string()).optional(),
});

/** A user instruction the film must honour (R1 locks): the user's own words, verbatim. */
export const LockSchema = z.object({
  // framing = shot size, lens or speed words ("close-up", "macro", "slow motion"); emotion = what a face
  // shows ("tears up", "laughs", "shocked"): both copied verbatim into the shots they apply to
  kind: z.enum(["camera_move", "framing", "emotion", "style", "action", "wardrobe", "setting", "aspect", "duration", "reference"]),
  text: z.string().min(1).max(300),
});
export type Lock = z.infer<typeof LockSchema>;

/** A place, with its own light and whether it is indoors (no fixed lighting phrase: ROADMAP R2). */
const Location = Entity.extend({
  interior: z.boolean().optional(),
  // the scene's light, written once: time of day + light colour; copied into every keyframe here
  light: z.string().max(300).optional(),
  // bystanders belong in this place (a busy market, a crowded street): they don't count as cast
  crowd: z.boolean().optional(),
  // A2 (batch 2): the place's real-world life (pedestrians, cyclists, traffic, birds, lit shop windows...) + density;
  // default on for public places (placeLife) unless the place says empty; items [] = the user asked for it empty
  life: LifeSchema.optional(),
  // F (batch 2): a consistent background cast for this place (the same extras in every shot here) and its own period
  // when it differs from the film's (era)
  extras: ExtrasSchema.optional(),
  era: EraSchema.optional(),
  // 180° rule: the line between the people here and the side the camera stays on
  lineOfAction: z.string().max(300).optional(),
  // Part B, per-place natural light (off unless set): how the light moves across this place's shots ("the dusk
  // deepens toward night"); compiled into every shot here after the first
  lightChange: z.string().max(200).optional(),
});

/** A2.5 story: hook -> build -> turn -> payoff. Shots map to beats; importance sets shot lengths (in code). */
export const BEAT_KINDS = ["hook", "build", "turn", "payoff"] as const;
export const BeatSchema = z.object({
  id: z.string().min(1).max(40),
  kind: z.enum(BEAT_KINDS),
  text: z.string().min(1).max(400), // what happens in this beat
  importance: z.number().int().min(1).max(3).default(2), // 3 = the key moment
});
export type Beat = z.infer<typeof BeatSchema>;

/** One line for tooltips and prompts. */
export function appearanceText(a: Appearance): string {
  return `Face: ${a.face}. Hair: ${a.hair}. Build: ${a.build}. Outfit: ${a.outfit}. Footwear: ${a.footwear}.${a.accessories?.length ? ` Always wearing: ${a.accessories.join(", ")}.` : ""}${a.wardrobeState ? ` Wardrobe state: ${a.wardrobeState}.` : ""}`;
}

/** What a character_sheet node is generated from: name, description, then the locked appearance. */
export function characterDescription(c: { name: string; description: string; appearance?: Appearance }): string {
  return c.appearance ? `${c.name}: ${c.description} ${appearanceText(c.appearance)}` : `${c.name}: ${c.description}`;
}

/**
 * PHASE 4 free continuity option (docs/EDITOR_PASS.md §7): a shot with continues: true gets its keyframe
 * drawn from the previous shot's trimmed last frame. Off by default; CONTINUITY_LAST_FRAME=1 turns it on
 * (the API adds the graph edge, the worker adds the frame).
 */
export function continuityLastFrameOn(env: Record<string, string | undefined>): boolean {
  return env.CONTINUITY_LAST_FRAME === "1";
}

/** Screen direction of a shot's main movement: left to right, right to left, toward or away from the camera. */
export const SCREEN_DIRECTIONS = ["ltr", "rtl", "toward", "away"] as const;
export type ScreenDirection = (typeof SCREEN_DIRECTIONS)[number];

export const ShotSchema = z.object({
  id: z.string().min(1).max(40),
  order: z.number().int().min(1),
  characterIds: z.array(z.string()),
  subjectIds: z.array(z.string()).default([]), // animals, products, vehicles, objects in the shot
  locationId: z.string().nullable(),
  // ViMax ff_desc: a still photograph of the shot's first instant (size, angle, who is where and
  // which way they face, foreground/middle/background, place, light). No ongoing action.
  firstFrame: z.string().min(1).max(900),
  action: z.string().min(1).max(600), // what happens during the shot (subject motion only)
  camera: z.enum(CAMERAS),
  angle: z.enum(["eye_level", "low", "high", "overhead"]).default("eye_level"),
  // which way the main person faces at the first instant; "away" = seen from behind (no face reference is sent)
  facing: z.enum(["camera", "side", "away"]).default("side"),
  // what the camera does, apart from what the people do (ViMax motion_desc split)
  cameraMove: z.enum(CAMERA_MOVES).default("static"),
  cameraMoveText: z.string().max(300).optional(), // the user's own camera words, copied unchanged
  framingText: z.string().max(200).optional(), // the user's own size/lens/speed words ("macro", "slow motion"), unchanged
  emotion: z.string().max(200).optional(), // the user's own emotion words this shot's face shows ("tears up"), unchanged
  beatId: z.string().max(40).optional(), // A2.5: the beat this shot belongs to
  // what this shot changes: new information, the action moving on, or an emotion; a shot that changes nothing is cut
  change: z.object({ kind: z.enum(["info", "action", "emotion"]), text: z.string().min(1).max(300) }).optional(),
  endState: z.string().max(400).optional(), // where everyone/everything is at the shot's last instant (the next shot starts here)
  // ViMax reference selector (set by code from its answer, never by the shot-list LLM): which
  // portrait view of each person and whether the location image go into this keyframe, and why
  refs: z.object({
    views: z.array(z.object({ characterId: z.string(), view: z.enum(["front", "side", "back"]) })).max(4),
    location: z.boolean(),
    reason: z.string().max(400),
  }).optional(),
  // lengths are assigned by code (assignDurations), never by the LLM: it only sets a relative weight
  weight: z.number().int().min(1).max(3).default(1),
  durationSec: z.number().int().min(1).max(60).default(5), // assigned by code; the LLM's value is ignored
  // live = real action (walking, eating, handing over) -> video model; ambient = mood, establishing,
  // reaction, stillness -> a living still made in seconds for $0 (QUICKSTART_MASTERPLAN §5.5-5.6)
  motion: z.enum(["live", "ambient"]).default("live"),
  // PHASE 4 continuity (docs/EDITOR_PASS.md §2, §5-§7): plan notes read by code from the session's plan, never
  // node params (params are hashed). continues = this shot picks up the previous shot's action at the same
  // moment in the same place (cut on action; its keyframe may be made from that shot's last frame);
  // timePasses = time passes before this shot (a dissolve); direction = screen direction of the main movement
  continues: z.boolean().optional(),
  timePasses: z.boolean().optional(),
  direction: z.enum(SCREEN_DIRECTIONS).nullable().optional(),
  // Part C Script mode: the 1-based number of the user's script scene this shot films (set by the planner)
  scene: z.number().int().min(1).max(20).optional(), // MAX_SHOTS
  // the user's own words for this shot, verbatim from their script (set by code from parseScript, never by the LLM)
  scriptText: z.string().max(2000).optional(),
  // Part B Shot Spec v2: explicit, typed fields the prompts are compiled from (all optional: resolveSpec fills the rest)
  spec: ShotSpecSchema.optional(),
});

/** Screenwriter stage (ViMax port): the story an idea becomes, then the script by scenes. */
export const StorySchema = z.object({
  title: z.string().min(1).max(200),
  logline: z.string().min(1).max(400),
  characters: z.array(z.object({ name: z.string().min(1).max(80), traits: z.string().max(400), motivation: z.string().max(300) })).max(4).default([]),
  setting: z.string().min(1).max(400),
  goal: z.string().min(1).max(300),
  narrative: z.string().min(1).max(4000),
});
export type Story = z.infer<typeof StorySchema>;
/** The reference selector's answer: per shot, the indices of the chosen reference descriptions and why. */
export const RefSelectionSchema = z.object({
  shots: z.array(z.object({ shotId: z.string().min(1).max(40), images: z.array(z.number().int().min(0).max(40)).max(8), reason: z.string().min(1).max(400) })).max(20),
});
// the scene count scales with the film (scriptSceneMax): 20 is only the schema's outer bound
export const ScriptSchema = z.object({ scenes: z.array(z.string().min(1).max(2000)).min(1).max(20) });

/** Most script scenes for a film: 6, or one per 5 s for longer films (a 60 s film may have 12). */
export function scriptSceneMax(durationSec: number): number {
  return Math.max(6, Math.ceil(durationSec / 5));
}
export function checkScript(scenes: string[], durationSec: number): string[] {
  const max = scriptSceneMax(durationSec);
  return scenes.length > max ? [`write at most ${max} scenes for this ${durationSec}s film (got ${scenes.length})`] : [];
}

/** Most locations a plan may have: one per scripted place (Script mode); Idea mode keeps to 3 by its prompt. */
export const MAX_LOCATIONS = 8;

export const ShotListSchema = z.object({
  title: z.string().min(1).max(200),
  logline: z.string().max(500).optional(), // one or two sentences for the plan card
  // real, identifiable people the idea asks to show (we only make films with fictional people)
  realPeople: z.array(z.string().min(1).max(80)).max(10).default([]),
  // Round 2c: contradictions in the user's own request the planner noticed (time of day, place, who is there...), asked
  // on the plan card with 2-3 short answers; never a refusal (the plan is made anyway, with its best reading)
  questions: z.array(z.object({ text: z.string().min(3).max(200), options: z.array(z.string().min(1).max(80)).min(2).max(3) })).max(3).optional(),
  characters: z.array(Character).max(4).default([]), // people only; [] for films without people
  subjects: z.array(Subject).max(4).default([]),
  // Idea mode plans 1 to 3; Script mode one per place the user's script names (Part C: Lantern has 5)
  locations: z.array(Location).min(1).max(MAX_LOCATIONS),
  // F (batch 2): the film's period ("1970s", "present day"): wardrobe, vehicles and props of that era in every prompt
  era: EraSchema.optional(),
  locks: z.array(LockSchema).max(12).default([]), // R1: the user's explicit instructions, verbatim
  beats: z.array(BeatSchema).max(5).default([]), // A2.5: planned first; every shot maps to one
  // the screenwriter stage's output (set by code, never by the shot-list LLM): shown on the plan card + ledger
  story: StorySchema.optional(),
  script: z.array(z.string().max(2000)).max(20).optional(),
  // Part 1: the concept the user picked (set by code, never by the shot-list LLM; later parts read its transitions)
  concept: ConceptSchema.optional(),
  // ads gap #1 (creative director step, set by code before the shot list; never by the shot-list LLM): the ad's chosen
  // creative (formula, premise, beats, dialogue lines, tagline, CTA) and its scored alternatives
  creative: CreativeSchema.optional(),
  // ads gaps #2/#3 (written by the planner when asked for blocking / coverage): per scene, where everyone stands and
  // faces, eye lines, the props and signs in their places; every shot of that scene keeps it (blocking.ts)
  blocking: z.array(BlockingSchema).max(8).optional(),
  // the user's reference photos and what each is for (set by code after planning, never by the LLM)
  references: z.array(z.object({
    assetId: z.string(), assetKey: z.string(), role: z.enum(["location", "character", "subject", "style"]),
    targetId: z.string().optional(), description: z.string().max(400).optional(),
    people: z.number().int().min(0).max(20).optional(), // people already in the photo
    // E1 @mentions: the library item's name (binding is by name) and a product's printed label (E2 checks it)
    name: z.string().max(60).optional(), handle: z.string().max(32).optional(), labelText: z.string().max(300).optional(),
  })).max(8).default([]), // E1: actor + product + place + look per film, several actors
  shots: z.array(ShotSchema).min(1).max(20), // MAX_SHOTS
  // Part B: 2 = this plan's prompts are compiled from shot specs (set by code; older plans keep their prompts)
  specVersion: z.literal(2).optional(),
  // Part B: the planner style the user picked (set by code); "calm_wide" = fewer, longer, mostly wide locked-off
  // shots with the subject small and exactly one close-up
  style: z.enum(PLAN_STYLES).optional(),
  // E3 Ad mode: the look the user picked for the ad (set by code); every keyframe uses it instead of the film looks
  adLook: z.enum(AD_LOOKS).optional(),
  styleBible: z.enum(STYLE_BIBLE_IDS).optional(), // gap #7: the session's style bible (set by code, never by the LLM)
  // WORKFLOWS_PLAN Phase 2: the workflow preset the plan was made with (set by code, never by the LLM). Old plans have
  // none: their preset comes from style + adLook (workflowFor)
  workflow: z.enum(WORKFLOW_IDS).optional(),
  // WORKFLOWS_PLAN §4e-2 (Phase 6b, set by code): the transcript timed from the voice track, one line per sentence, and
  // the voice track itself (laid once, unbroken, under the whole film; never generated per shot)
  dialogue: DialogueSchema.optional(),
  // WORKFLOWS_PLAN §4g-6 (Phase 6c): a costume per world (the planner sets it when the text names one: "in a samurai
  // outfit in Tokyo"): from fromShotId on, the character wears it; face, hair, build never change
  costumes: z.array(z.object({ characterId: z.string().min(1).max(40), fromShotId: z.string().min(1).max(40), outfit: z.string().min(1).max(300), footwear: z.string().max(120).optional() })).max(4).optional(),
  // WORKFLOWS_PLAN §4d (Phase 6c, set by code): the place pack of world B when no hand-written pack fits (placeResearch)
  placePack: PlacePackSchema.optional(),
  voiceTrack: z.object({ assetId: z.string().min(1).max(80), source: z.enum(["world_a", "audio", "tts"]), offsetSec: z.number().min(0).default(0) }).optional(),
  // GAPS_1126 #9 (set by code, never by the LLM): script-only films with an AI voice: who says which line in which shot
  // and in which voice; rendered at approve into each speaking shot's own recording (spec.speech, tts: true)
  aiVoice: AiVoiceSchema.optional(),
  // GAPS_1126 #1 (set by code, never by the LLM): the user's reference video (role motion / structure) and the segment of it
  // that matches each shot; sent to fal as @Video only on Seedance reference-to-video shots (falRefs.ts)
  refVideo: RefVideoPlanSchema.optional(),
  // E5 brand kit (set by code from the mentioned library items, never by the LLM): the real product photo for the
  // packshot, the logo, the call to action; the finished ad gets them (apps/worker/src/assembly/brand.ts)
  brand: z.object({ productKey: z.string().max(300).optional(), productName: z.string().max(60).optional(), logoKey: z.string().max(300).optional(), cta: z.string().max(80).optional() }).optional(),
  // Part B: 1-2 continuity anchors (a character's wardrobe, a key object), compiled into every prompt they apply to
  anchors: z.array(AnchorSchema).max(2).optional(),
  // Part 2 structure options (off unless the user's text asks): a 0.5 s flash of a later shot before shot 1, and an
  // end card (one line + the logo, brand fonts) after the last shot; both made by the editor
  coldOpen: z.object({ shotId: z.string().min(1).max(40) }).optional(),
  endCard: z.object({ text: z.string().max(80).optional() }).optional(),
  // ads gap #14: an opening title card (the planner sets it only when the user's text asks for a title; assembly joins it
  // before the first shot only when the session's user text asks, titleCardFor in titleCard.ts)
  titleCard: TitleCardSchema.optional(),
  // ads gap #9: motion-graphics segments (headline, glass card, split, logo sting) cut into the film (assembly/motionPlan.ts)
  graphics: PlanGraphics.optional(),
  // Part 8 social format: short text overlays on shots (a hook line, a beat), drawn by the editor with the end card's
  // text rasteriser; only when the style is "social" or the user's text asks for on-screen text
  overlays: z.array(z.object({ shotId: z.string().min(1).max(40), text: z.string().min(1).max(48) })).max(4).optional(),
});

export type ShotList = z.infer<typeof ShotListSchema>;
export type Shot = z.infer<typeof ShotSchema>;

export const MAX_FILM_SECONDS = 60;
/** A2.5: films of 15 / 30 / 60 s get about one shot per 3-5 s. */
export const MAX_SHOTS = 20;
export const MIN_SHOT_SEC = 3;

/**
 * Checks Zod cannot express (SPEC §6.2). Returns a list of problems; empty
 * means valid. These messages are fed back to the LLM in the repair loop,
 * so they are written as instructions it can act on.
 */
/** durations: false in the planner's repair loop, where lengths are not set yet (code assigns them afterwards). */
export function checkShotList(list: ShotList, opts: { story?: boolean; durations?: boolean; locks?: boolean } = {}): string[] {
  const errors: string[] = [];
  // a Script-mode plan (its shots carry the script's own text) never runs the lock checks, wherever it is checked
  // (planning, approve, edit, sync): the scene text reaches the prompt verbatim
  const locks = opts.locks ?? !list.shots.some((s) => s.scriptText);
  if (opts.story) errors.push(...checkStory(list));
  const charIds = new Set(list.characters.map((c) => c.id));
  const subjectIds = new Set(list.subjects.map((x) => x.id));
  const locIds = new Set(list.locations.map((l) => l.id));

  const dupes = (ids: string[]) => ids.filter((id, i) => ids.indexOf(id) !== i);
  for (const [what, ids] of [["character/subject", [...list.characters.map((c) => c.id), ...list.subjects.map((x) => x.id)]], ["location", list.locations.map((l) => l.id)], ["shot", list.shots.map((s) => s.id)]] as const) {
    for (const d of new Set(dupes([...ids]))) errors.push(`${what} id "${d}" is used more than once; ids must be unique`);
  }

  for (const shot of list.shots) {
    // R6: the main subject is never a still; ambient (living still) is only for empty places
    const shown = [...shot.characterIds, ...shot.subjectIds];
    if (shot.motion === "ambient" && shown.length > 0) errors.push(`shot ${shot.id} is "ambient" but shows ${shown.join(", ")}; a shot with a person, animal or object is "live" (ambient is only for empty places)`);
    for (const id of shot.subjectIds) if (!subjectIds.has(id)) errors.push(`shot ${shot.id} uses subject id "${id}" which is not in subjects`);
    if (/\b(is about to|starts? to|begins? to|slowly|gradually)\b/i.test(shot.firstFrame)) errors.push(`shot ${shot.id} "firstFrame" describes ongoing action; write a still photograph of the first instant (pose, position, facing)`);
    for (const c of shot.characterIds) {
      if (!charIds.has(c)) errors.push(`shot ${shot.id} uses character id "${c}" which is not in characters`);
    }
    if (shot.locationId !== null && !locIds.has(shot.locationId)) {
      errors.push(`shot ${shot.id} uses location id "${shot.locationId}" which is not in locations (use null for none)`);
    }
  }

  errors.push(...checkAppearance(list));

  // R1: the user's camera words must reach a shot verbatim (Script mode: off; the whole scene text reaches the prompt verbatim)
  for (const lock of !locks ? [] : list.locks.filter((l) => l.kind === "camera_move")) {
    if (!list.shots.some((s) => (s.cameraMoveText ?? "").toLowerCase().includes(lock.text.toLowerCase()))) {
      errors.push(`the user asked for the camera move "${lock.text}"; copy those exact words into "cameraMoveText" of the shot(s) it applies to`);
    }
  }
  for (const [kind, field, what] of [["framing", "framingText", "shot size, lens or speed"], ["emotion", "emotion", "emotion"]] as const) {
    for (const lock of !locks ? [] : list.locks.filter((l) => l.kind === kind)) {
      if (!list.shots.some((s) => (s[field] ?? "").toLowerCase().includes(lock.text.toLowerCase()))) {
        errors.push(`the user asked for the ${what} "${lock.text}"; copy those exact words into "${field}" of the shot(s) it applies to`);
      }
    }
  }
  // shot variety: back-to-back shots in one place differ in shot size or camera angle. Not for a Script-mode plan
  // (shots carry the script's text): the script decides the framing, wherever the plan is checked (approve/edit/sync;
  // 2026-11-23 THE DOOR could not be approved)
  const ordered = [...list.shots].sort((a, b) => a.order - b.order);
  for (let i = locks ? 1 : ordered.length; i < ordered.length; i++) {
    const a = ordered[i - 1]!, b = ordered[i]!;
    if (a.locationId === b.locationId && a.camera === b.camera && a.angle === b.angle) errors.push(`shots ${a.id} and ${b.id} follow each other in the same place with the same size (${b.camera}) and angle (${b.angle}); change the size or the angle of ${b.id}`);
  }
  // scene light: the time of day and light colour come from the location, the same in every shot
  const locs = new Map(list.locations.map((l) => [l.id, l]));
  for (const shot of list.shots) {
    const light = shot.locationId ? locs.get(shot.locationId)?.light : undefined;
    if (!light) continue;
    for (const m of shot.firstFrame.matchAll(TIME_OF_DAY)) {
      if (!light.toLowerCase().includes(m[0].toLowerCase())) errors.push(`shot ${shot.id} firstFrame says "${m[0]}" but its location's light is "${light}"; the light and time of day come from the location: remove them from the firstFrame or match the location`);
    }
    // light lock: a light EVENT in one shot (a blinding sun burst, a flash) relights the scene; the
    // scene's light line is the only light (Ridge at Dawn s3: "a brilliant blinding burst of the rising sun")
    for (const m of `${shot.firstFrame} ${shot.action}`.matchAll(LIGHT_EVENT)) {
      if (!light.toLowerCase().includes(m[0].toLowerCase())) errors.push(`shot ${shot.id} says "${m[0]}" but the scene's light is "${light}"; every shot in a place has that same light: describe the light only through the location`);
    }
  }
  // distinct shots: two shots may not share size, angle and the same first frame
  for (let i = 0; i < list.shots.length; i++) for (let j = i + 1; j < list.shots.length; j++) {
    const a = list.shots[i]!, b = list.shots[j]!;
    if (a.camera === b.camera && a.angle === b.angle && jaccard(a.firstFrame, b.firstFrame) > 0.8) errors.push(`shots ${a.id} and ${b.id} describe the same frame; change the size, angle or where the subject is`);
  }

  // R2: an open-air place never gets indoor words (the old fixed "window light" turned a cliff into a room)
  for (const l of list.locations) {
    const indoor = INDOOR_WORDS.exec(`${l.description} ${l.light ?? ""}`);
    if (l.interior === false && indoor) errors.push(`location ${l.id} is outdoors (interior: false) but says "${indoor[0]}"; describe open-air surroundings and natural light only`);
  }

  // Part 2 structure: a cold open flashes a LATER shot of this plan before shot 1
  if (list.coldOpen) {
    const at = ordered.findIndex((x) => x.id === list.coldOpen!.shotId);
    if (at < 0) errors.push(`"coldOpen.shotId" is "${list.coldOpen.shotId}", which is not a shot id; name a later shot of the plan or remove "coldOpen"`);
    else if (at === 0) errors.push(`"coldOpen" flashes shot ${list.coldOpen.shotId}, which is already the first shot; name a later shot or remove "coldOpen"`);
  }
  const orders = list.shots.map((s) => s.order).sort((a, b) => a - b);
  if (orders.some((o, i) => o !== i + 1)) {
    errors.push(`shot "order" values must be unique and run 1..${list.shots.length} with no gaps (got ${orders.join(", ")})`);
  }

  const total = list.shots.reduce((sum, s) => sum + s.durationSec, 0);
  // the model's own durationSec is ignored (assignDurations sets every length), so this is only checked
  // after code assigned them; in the repair loop it rejected 14-16-shot structure plans at the default 5 s
  if (opts.durations !== false && total > MAX_FILM_SECONDS) errors.push(`total duration is ${total}s; it must be at most ${MAX_FILM_SECONDS}s`);
  // the workflow preset's plan checks (WORKFLOWS_PLAN Phase 2): the plan's preset decides which run
  const checks = checksFor(list);
  // Part 8 social format: a hook in the first 2 s, overlays on real shots, <= 35 s
  if (checks.includes("social")) errors.push(...checkSocial(list, opts));
  // E3 Ad mode: the product within 3 s, the packshot last, the CTA end card
  if (checks.includes("ad")) errors.push(...checkAd(list, opts));
  // WORKFLOWS_PLAN Phase 4: the transition film (one switch, world A then world B, the hero across, a wide reveal)
  if (checks.includes("transition")) errors.push(...checkTransition(list, opts));
  // action motion item 7: one strike per shot, attack -> impact -> reaction, contact + beat on hits, the best angle
  if (checks.includes("action")) errors.push(...checkAction(list));
  // ads gaps #2/#3: the scene blocking maps and coverage roles (a no-op for plans without them)
  errors.push(...checkBlocking(list));
  // ads gap #8: planned in-picture text (short must-read lines, a set's signs the same in every angle)
  errors.push(...checkPlannedText(list));
  return errors;
}

const SIZE_RANK: Record<string, number> = { wide: 0, medium: 1, over_shoulder: 2, close: 2 };

/**
 * A2.5 story & flow (the planner's repair loop): a beat sheet, every shot on a beat and changing
 * something, end states that hand over to the next shot, a line of action for two-person places,
 * and wide -> medium -> close coverage on the key moment.
 */
export function checkStory(list: ShotList): string[] {
  const errors: string[] = [];
  const shots = [...list.shots].sort((a, b) => a.order - b.order);
  const beats = list.beats;
  const want = Math.min(3, shots.length);
  if (beats.length < want) errors.push(`plan the beat sheet first: ${want === 3 ? "3 to 5 beats (hook, build, turn, payoff)" : `${want} beat${want > 1 ? "s" : ""} (one per shot)`} in "beats"; you have ${beats.length}`);
  if (beats.length >= 2) {
    if (beats[0]!.kind !== "hook") errors.push(`the first beat must be the "hook" (it is "${beats[0]!.kind}")`);
    if (beats[beats.length - 1]!.kind !== "payoff") errors.push(`the last beat must be the "payoff" (it is "${beats[beats.length - 1]!.kind}")`);
  }
  const beatIndex = new Map(beats.map((b, i) => [b.id, i]));
  let last = -1;
  for (const shot of shots) {
    const i = shot.beatId ? beatIndex.get(shot.beatId) : undefined;
    if (beats.length && i === undefined) errors.push(`shot ${shot.id} has no "beatId" from "beats"; every shot belongs to one beat`);
    else if (i !== undefined && i < last) errors.push(`shot ${shot.id} goes back to beat ${shot.beatId}; shots follow the beats in order`);
    if (i !== undefined) last = Math.max(last, i);
    if (!shot.change?.text?.trim()) errors.push(`shot ${shot.id} needs "change": what it changes (new information, the action moving on, or an emotion); a shot that changes nothing is cut`);
  }
  for (const b of beats) if (!shots.some((s) => s.beatId === b.id)) errors.push(`beat ${b.id} has no shot; give it a shot or drop the beat`);
  for (let i = 1; i < shots.length; i++) {
    const a = shots[i - 1]!, b = shots[i]!;
    if (!a.endState?.trim()) errors.push(`shot ${a.id} needs "endState": where everyone is at its last instant (shot ${b.id} starts there)`);
    if (a.change?.text && b.change?.text && jaccard(a.change.text, b.change.text) > 0.8) errors.push(`shots ${a.id} and ${b.id} change the same thing; shot ${b.id} must move the story on or be cut`);
  }
  // 180° rule: a place where two or more people share a shot keeps one line of action
  for (const l of list.locations) {
    if (shots.some((s) => s.locationId === l.id && s.characterIds.length >= 2) && !l.lineOfAction?.trim()) errors.push(`location ${l.id} has two people in a shot: add "lineOfAction" (who is screen-left, who is screen-right; the camera stays on one side)`);
  }
  // coverage: the key moment (most important beat) with 3+ shots runs wide -> medium -> close
  const key = [...beats].sort((a, b) => b.importance - a.importance)[0];
  const keyShots = key ? shots.filter((s) => s.beatId === key.id) : [];
  if (keyShots.length >= 3) {
    // a wider shot (wide or medium) comes before the close-up of the key moment
    const ranks = keyShots.map((s) => SIZE_RANK[s.camera] ?? 1);
    const firstWide = ranks.findIndex((r) => r <= 1), lastClose = ranks.lastIndexOf(2);
    if (firstWide < 0 || lastClose < 0 || firstWide > lastClose) errors.push(`the key moment (beat ${key!.id}) is covered wide -> medium -> close: its shots ${keyShots.map((s) => `${s.id} ${s.camera}`).join(", ")} need a wide or medium shot before a close shot`);
  }
  return errors;
}

const TIME_OF_DAY = /\b(dawn|sunrise|morning|midday|noon|afternoon|golden hour|sunset|dusk|twilight|evening|night|midnight|blue hour)\b/gi;
const LIGHT_EVENT = /\b(blinding|brilliant burst|burst of (?:the )?(?:rising |setting )?sun(?:light)?|sun ?burst|lens flare|(?:camera )?flash(?:light)?|spotlight|sunbeams?|shafts? of (?:sun)?light)\b/gi;
const INDOOR_WORDS = /\b(window(?:s|sill)?|room|ceiling|indoors?|interior|lamp|curtains?|wall lamp|hallway|corridor)\b/i;
const BAREFOOT = /\b(bare[- ]?foot(ed)?|bare feet|shoeless|no shoes|without (?:her |his |their |any )?shoes|in (?:her|his|their) socks|(?:kicks?|takes?|pulls?) off (?:her|his|their) (?:shoes|boots|sneakers|trainers|sandals|heels))\b/i;
const SHOE = /\b(shoes?|boots?|sneakers?|trainers?|sandals?|heels|loafers?|slippers?|flip[- ]?flops?|clogs?)\b/i;
const NO_FOOTWEAR = /\b(none|no shoes|barefoot|bare feet|bare-foot)\b/i;
const OUTFIT_CHANGE = /\b(changes? (?:into|clothes|outfits?)|(?:gets? )?undress(?:es|ed)?|strips? off|(?:takes?|pulls?|throws?) off (?:her|his|their) (?:coat|jacket|shirt|sweater|hoodie|dress|clothes|hat|cap|scarf)|(?:puts?|slips?) on (?:a|an|her|his|their) (?:different|new|another) )/i;
const HAIR_COLOUR = /\b(black|blonde?|brown|red|grey|gray|white|silver|auburn|ginger|brunette|pink|blue|green|purple)(?:[- ]haired|\s+hair)\b/i;
const BALD = /\bbald\b/i;

/**
 * Shot actions may not contradict a character's locked appearance (footwear,
 * outfit changes, hair colour). Checks the characters the action names, else
 * every character in the shot; only flags when none of them fit.
 */
export function checkAppearance(list: ShotList): string[] {
  const errors: string[] = [];
  const chars = new Map(list.characters.map((c) => [c.id, c]));
  for (const shot of list.shots) {
    const inShot = shot.characterIds.map((id) => chars.get(id)).filter((c): c is ShotList["characters"][number] => !!c);
    const named = inShot.filter((c) => new RegExp(`\\b${escapeRe(c.name.split(/\s+/).at(-1) ?? c.name)}\\b`, "i").test(shot.action));
    const who = named.length ? named : inShot;
    if (who.length === 0) continue;
    const names = who.map((c) => c.name).join(" / ");
    const fix = "rewrite the action so it matches the locked appearance (do not change the appearance)";

    const bare = BAREFOOT.exec(shot.action);
    if (bare && who.every((c) => !NO_FOOTWEAR.test(c.appearance.footwear))) {
      errors.push(`shot ${shot.id} says "${bare[0]}" but ${names} wear${who.length > 1 ? "" : "s"} "${who.map((c) => c.appearance.footwear).join('" / "')}" (locked footwear); ${fix}`);
    } else if (!bare) {
      const shoe = SHOE.exec(shot.action);
      if (shoe && who.every((c) => NO_FOOTWEAR.test(c.appearance.footwear))) {
        errors.push(`shot ${shot.id} mentions "${shoe[0]}" but ${names} ${who.length > 1 ? "are" : "is"} barefoot (locked footwear); ${fix}`);
      }
    }

    const change = OUTFIT_CHANGE.exec(shot.action);
    if (change) errors.push(`shot ${shot.id} says "${change[0].trim()}" but outfits are locked for the whole film (${names}: "${who[0]!.appearance.outfit}"); ${fix}`);

    const hair = HAIR_COLOUR.exec(shot.action);
    if (hair) {
      const colour = hair[1]!.toLowerCase().replace("gray", "grey").replace(/^blond$/, "blonde");
      const fits = (h: string) => h.toLowerCase().replace(/gray/g, "grey").replace(/\bblond\b/g, "blonde").includes(colour);
      if (who.every((c) => !fits(c.appearance.hair))) errors.push(`shot ${shot.id} says "${hair[0]}" but ${names}'s locked hair is "${who.map((c) => c.appearance.hair).join('" / "')}"; ${fix}`);
    }
    if (BALD.test(shot.action) && who.every((c) => !BALD.test(c.appearance.hair))) {
      errors.push(`shot ${shot.id} says "bald" but ${names}'s locked hair is "${who.map((c) => c.appearance.hair).join('" / "')}"; ${fix}`);
    }
  }
  return errors;
}

function jaccard(a: string, b: string): number {
  const w = (t: string) => new Set(t.toLowerCase().match(/[a-z]+/g) ?? []);
  const A = w(a), B = w(b);
  const inter = [...A].filter((x) => B.has(x)).length;
  return inter / Math.max(1, A.size + B.size - inter);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The length the user picked, +/- 10% (QUICKSTART_MASTERPLAN §4: 10s -> 9..11s). */
export function targetRange(targetSec: number): { min: number; max: number } {
  return { min: Math.floor(targetSec * 0.9), max: Math.ceil(targetSec * 1.1) };
}

/**
 * Clip lengths for a film on a model with a native clip length (Wan 2.2: 4n+1 frames at 16 fps, up
 * to 81 = 5 s): as many full-length clips as fit, the remainder as one shorter clip (>= 3 s);
 * a remainder under 3 s is shared with the last full clip (6 s -> 3 + 3, 7 s -> 4 + 3).
 * Lengths always sum exactly to the target. 15 s -> 5+5+5, 8 s -> 5+3, 12 s -> 5+4+3.
 */
export function clipPlan(targetSec: number, clipSec: number): number[] {
  const t = Math.max(1, Math.round(targetSec));
  if (t <= clipSec) return [t];
  const full = Math.floor(t / clipSec), rest = t - full * clipSec;
  if (rest === 0) return Array(full).fill(clipSec);
  if (rest >= 3) return [...Array(full).fill(clipSec), rest];
  const pair = clipSec + rest; // e.g. 5 + 1 = 6 -> 3 + 3
  return [...Array(full - 1).fill(clipSec), Math.ceil(pair / 2), Math.floor(pair / 2)];
}

/**
 * Shot count for a target length: with a native clip length the film is exactly clipPlan(...)
 * shots; otherwise any count whose shots can be 3-8 s each.
 */
export function shotCountRange(targetSec: number, clipSec?: number): { min: number; max: number } {
  // A2.5: about one shot per 3-5 s (each shot is at most one clip of the model)
  if (clipSec) { const min = minShotsWithHandles(targetSec, clipSec); return { min, max: Math.min(MAX_SHOTS, Math.max(min, Math.floor(targetSec / MIN_SHOT_SEC))) }; }
  return { min: Math.max(1, Math.ceil(targetSec / 8)), max: Math.max(1, Math.floor(targetSec / 3)) };
}

/**
 * Editor handles (supervisor, 2026-11-22): a clip is at most clipSec (Wan: 5 s), and every shot except the
 * payoff keeps >= 1 s of handle inside its clip, so non-payoff shots are at most clipSec - 1 (4 s).
 * Fewest shots for a film: the payoff takes clipSec, the rest at most clipSec - 1 each.
 */
export function minShotsWithHandles(targetSec: number, clipSec: number): number {
  return 1 + Math.ceil(Math.max(0, Math.round(targetSec) - clipSec) / Math.max(1, clipSec - 1));
}

/** Part 2 calm wide: 4-5 s holds (Shayan 2026-11-23: 6-7 shots per 30 s). */
export const CALM_HOLD_SEC = [4, 5] as const;
export function calmWideShotRange(targetSec: number, clipSec: number = CALM_HOLD_SEC[1]): { min: number; max: number } {
  const hi = Math.min(clipSec, CALM_HOLD_SEC[1]);
  const min = Math.max(1, Math.ceil(Math.round(targetSec) / hi));
  return { min, max: Math.min(MAX_SHOTS, Math.max(min, Math.floor(Math.round(targetSec) / CALM_HOLD_SEC[0]))) };
}

/** The payoff shot: the last shot of the payoff beat, else the film's last shot. */
export function payoffShotId(list: Pick<ShotList, "shots" | "beats">): string | undefined {
  const ordered = [...list.shots].sort((a, b) => a.order - b.order);
  const payoff = (list.beats ?? []).find((b) => b.kind === "payoff");
  return [...ordered].reverse().find((s) => payoff && s.beatId === payoff.id)?.id ?? ordered.at(-1)?.id;
}

/** Repair-loop check: only the shot COUNT is the planner's job (it never does arithmetic). */
export function checkTargetLength(list: ShotList, targetSec: number, clipSec?: number, range?: { min: number; max: number }): string[] {
  // a STRUCTURE reference video sets the count (structureShotCount): its range wins over the 3-5 s rule
  const { min, max } = range ?? shotCountRange(targetSec, clipSec);
  const n = list.shots.length;
  if (n >= min && n <= max) return [];
  return [min === max ? `plan exactly ${min} shot${min > 1 ? "s" : ""} for this ${targetSec}s film` : `plan between ${min} and ${max} shots for this ${targetSec}s film`];
}

/**
 * Code assigns every shot's length (never the LLM): native clip length when the model has one,
 * else the target split by each shot's weight (largest remainder), each kept within 3-8 s.
 * Returns a copy whose durations sum exactly to the target when that is possible.
 */
export function assignDurations(list: ShotList, targetSec: number, clipSec?: number): ShotList {
  const all = [...list.shots].sort((a, b) => a.order - b.order);
  if (clipSec) {
    // Part 2 rhythm: a shot with a planned on-screen length shorter than its clip (spec.cutSec: acceleration, a 0.5 s
    // flash burst) is cut from a longer clip: the clip keeps a handle, the film counts only its cutSec
    const flash = new Map(all.filter((s) => s.spec?.cutSec !== undefined && s.spec.cutSec < clipSec).map((s) => [s.id, Math.min(clipSec, Math.max(MIN_SHOT_SEC, Math.ceil(s.spec!.cutSec! + 1)))]));
    const shots = all.filter((s) => !flash.has(s.id));
    if (!shots.length) return { ...list, shots: list.shots.map((s) => ({ ...s, durationSec: flash.get(s.id)! })) };
    // A2.5 pacing: every shot starts at the shortest useful clip (3 s, or an even share when the film
    // is shorter), then the rest goes to the shots of the most important beats first, each up to the
    // model's clip length. Sums exactly to the target whenever n is within shotCountRange.
    const n = shots.length;
    const T = Math.max(1, Math.round(targetSec - all.reduce((t, s) => t + (flash.has(s.id) ? s.spec!.cutSec! : 0), 0)));
    // calm wide (Part 2): 4-5 s holds; the editor keeps at least planned - 0.5 s, so a 5 s clip still has a handle
    const calm = list.style === "calm_wide";
    const lo = Math.min(calm ? CALM_HOLD_SEC[0] : MIN_SHOT_SEC, Math.max(1, Math.floor(T / n)));
    const len = new Map(shots.map((s) => [s.id, lo]));
    const importance = (s: Shot) => list.beats.find((b) => b.id === s.beatId)?.importance ?? s.weight ?? 1;
    const ranked = shots.map((s, i) => ({ s, i })).sort((a, b) => importance(b.s) - importance(a.s) || a.i - b.i).map((x) => x.s);
    // handles: every shot but the payoff stops 1 s short of the clip length (the editor trims inside it)
    const payoff = payoffShotId({ ...list, shots }); // a flash shot is never the payoff hold
    const cap = (s: Shot) => (s.id === payoff || calm ? clipSec : Math.max(lo, clipSec - 1));
    let left = T - lo * n;
    for (const s of ranked) {
      if (left <= 0) break;
      const add = Math.min(cap(s) - lo, left);
      len.set(s.id, lo + add);
      left -= add;
    }
    return { ...list, shots: list.shots.map((s) => ({ ...s, durationSec: flash.get(s.id) ?? len.get(s.id)! })) };
  }
  const shots = all;
  const w = (x: Shot) => list.beats.find((b) => b.id === x.beatId)?.importance ?? x.weight ?? 1; // beat importance first
  const total = shots.reduce((s, x) => s + w(x), 0);
  const raw = shots.map((x) => (targetSec * w(x)) / total);
  const lens = raw.map((r) => Math.min(8, Math.max(3, Math.floor(r))));
  let left = targetSec - lens.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, frac: r - Math.floor(r) })).sort((a, b) => b.frac - a.frac);
  for (let k = 0; left !== 0 && k < 100; k++) {
    const { i } = order[k % order.length]!;
    if (left > 0 && lens[i]! < 8) { lens[i]!++; left--; } else if (left < 0 && lens[i]! > 3) { lens[i]!--; left++; }
  }
  const byId = new Map(shots.map((s, i) => [s.id, lens[i]!]));
  return { ...list, shots: list.shots.map((s) => ({ ...s, durationSec: byId.get(s.id)! })) };
}

/** What the video provider will really deliver per clip (Modal caps clips; Seedance needs 4-15s). */
export interface OutputLimits { mode: "mock" | "free" | "paid"; maxClipSec: number | null; smokeClipSec: number | null; minClipSec: number }

export function deliveredSeconds(list: Pick<ShotList, "shots">, limits: OutputLimits): number {
  const clip = (d: number) => limits.smokeClipSec ?? Math.max(limits.minClipSec, limits.maxClipSec ? Math.min(d, limits.maxClipSec) : d);
  // every shot is a video-model clip now (ambient included): the provider's cap applies to all
  return Math.round(list.shots.reduce((s, x) => s + clip(x.durationSec), 0) * 10) / 10;
}

/** Plan card numbers: estimated $ (0 on free tiers) and minutes, from our own past runs when we have them. */
export interface PlanEstimate {
  usd: number; free: boolean; minutes: number; basis: "history" | "default"; runs: number;
  credits?: number; // follow-up plans: only what regenerates
  regenerate?: number; // follow-up: nodes that will be generated (new or changed)
  reused?: number; // follow-up: nodes whose outputs are reused as they are
  /** What Approve itself starts: references + keyframes (+ the AI voice's speech), never videos. Undefined: not priced. */
  approveUsd?: number;
}

/** "The Ascent" -> "The Ascent.mp4"; strips characters file systems reject. */
export function filmFileName(title: string): string {
  const clean = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
  return `${clean || "film"}.mp4`;
}

/** HTTP bodies for Quickstart. The checkbox is required (SPEC_ADDENDUM A6). */
export const QuickstartBody = z.object({
  script: z.string().min(20, "write at least a couple of sentences").max(8000),
  fictional: z.literal(true, { error: "confirm that these characters are fictional" }),
});
export const ApproveBody = z.object({ shotList: ShotListSchema });

/**
 * Which people/subjects get an identity reference image: only RECURRING ones (in 2+ shots), or one
 * the user gave a photo for. A one-shot character is written into its keyframe as text only.
 * The reference is for identity only, never for pose or composition (that comes from firstFrame).
 */
export function identityIds(list: ShotList): Set<string> {
  const count = new Map<string, number>();
  for (const s of list.shots) for (const id of [...s.characterIds, ...s.subjectIds]) count.set(id, (count.get(id) ?? 0) + 1);
  const ids = new Set([...count].filter(([, n]) => n >= 2).map(([id]) => id));
  for (const r of list.references) if ((r.role === "character" || r.role === "subject") && r.targetId) ids.add(r.targetId);
  return ids;
}

/**
 * A2.5 STRUCTURE reference: the reference's shot lengths (its pacing curve) resampled to n shots
 * and scaled to the film's length, each 1..clipSec s, summing exactly to the target (largest
 * remainder; a shot at its cap never takes more). Code, never the LLM.
 */
export function durationsFromPacing(refSec: number[], targetSec: number, clipSec: number, n: number): number[] {
  if (!refSec.length || n < 1) return [];
  // resample: shot i of n takes the reference shot at the same relative position
  const src = Array.from({ length: n }, (_, i) => refSec[Math.min(refSec.length - 1, Math.floor((i * refSec.length) / n))]!);
  const T = Math.max(n, Math.round(targetSec));
  const total = src.reduce((a, b) => a + b, 0) || n;
  const raw = src.map((x) => (x / total) * T);
  const out = raw.map((r) => Math.min(clipSec, Math.max(1, Math.floor(r))));
  let left = T - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, frac: r - Math.floor(r), r })).sort((a, b) => b.frac - a.frac || b.r - a.r);
  for (let pass = 0; left > 0 && pass < clipSec; pass++) for (const { i } of order) { if (left <= 0) break; if (out[i]! < clipSec) { out[i]!++; left--; } }
  for (let pass = 0; left < 0 && pass < clipSec; pass++) for (const { i } of [...order].reverse()) { if (left >= 0) break; if (out[i]! > 1) { out[i]!--; left++; } }
  return out;
}

/** STRUCTURE: the shot count for a film copying a reference with refShots shots. */
export function structureShotCount(refShots: number, targetSec: number, clipSec: number): number {
  return Math.min(MAX_SHOTS, Math.max(minShotsWithHandles(targetSec, clipSec), Math.min(refShots, Math.floor(targetSec))));
}

/**
 * Fixes the planner's mechanical slips in code instead of spending repairs on them: a shot that
 * shows a person, animal or object is "live" (R6: never an ambient still of the main subject).
 */
export function normalizePlan<T extends Pick<ShotList, "shots">>(list: T): T {
  return { ...list, shots: list.shots.map((s) => (s.motion === "ambient" && (s.characterIds.length || s.subjectIds.length) ? { ...s, motion: "live" as const } : s)) };
}

/**
 * Footwear fits the scene (supervisor review item 5): "barefoot" only when the user's text says so.
 * Four characters in the 2026-11-21 storyboard run were planned barefoot without being asked.
 */
export function checkFootwear(list: Pick<ShotList, "characters">, userText: string): string[] {
  if (/\bbare\s*-?\s*f(oo|ee)t(ed)?\b|\bbarefoot/i.test(userText)) return [];
  return list.characters
    .filter((c) => /\bbare\s*-?\s*f(oo|ee)t|barefoot/i.test(c.appearance?.footwear ?? ""))
    .map((c) => `${c.name}'s footwear is "barefoot" but the user never asked for bare feet: give shoes that fit the place and what they do (hiking boots, trainers, slippers or socks at home)`);
}

/**
 * R1 action locks: the user's own verb reaches a shot's action in some form ("walks" -> "walking"),
 * so the planner can't paraphrase it away ("walks" -> "strides", "drives" -> "accelerates").
 */
export function checkActionLocks(list: Pick<ShotList, "locks" | "shots">): string[] {
  const text = list.shots.map((s) => `${s.action} ${s.firstFrame}`).join(" ");
  return list.locks
    .filter((l) => l.kind === "action" && !verbInText(l.text, text))
    .map((l) => `the user asked for the action "${l.text}"; use the user's own words for it (any verb form, e.g. "${l.text}") in the "action" of the shot(s) it applies to`);
}

/** Verbs that only make sense with a direction (supervisor review P1.8: Wan played "scrambles up" downhill). */
const DIRECTED = /\b(climb(?:s|ing|ed)?|ascend(?:s|ing|ed)?|scal(?:es|ing|ed)|descend(?:s|ing|ed)?|scrambl(?:es|ing|ed))\b/i;
const DIRECTION = /\b(up|upward|upwards|uphill|toward(?:s)? the (?:summit|top|peak|ridge)|to the (?:summit|top|peak)|down|downward|downwards|downhill)\b/i;
export function checkDirections(list: Pick<ShotList, "shots">): string[] {
  return list.shots
    .filter((s) => DIRECTED.test(s.action) && !DIRECTION.test(s.action))
    .map((s) => `shot ${s.id} "${DIRECTED.exec(s.action)![0]}" has no direction: say which way in its action ("climbs UP the rock towards the summit")`);
}

/**
 * PHASE 4 continuity checks (docs/EDITOR_PASS.md §6), in the planner's repair loop:
 * - continues: true needs a shot right before it in the same place (it picks up that shot's moment), and
 *   never goes with timePasses (a continuous cut is not a time jump);
 * - composition (Part B): no two consecutive shots with the same size + third + facing; one facing (screen-left or
 *   screen-right) per place; the calm-wide style's rules when it was picked;
 * - screen direction: back-to-back shots in one place moving opposite ways (ltr then rtl) cross the line,
 *   unless the later shot's change is the action itself ("action": they turn back).
 */
export function checkContinuity(list: Pick<ShotList, "shots"> & Partial<Pick<ShotList, "characters" | "subjects" | "locations" | "anchors" | "style" | "blocking">>): string[] {
  const errors: string[] = [];
  // Part B: composition varies across consecutive shots, one screen direction per place, the calm-wide style's rules
  errors.push(...checkComposition(list), ...checkScreenFacing(list), ...checkSceneAxis(list), ...(checksFor(list).includes("calmWide") ? checkCalmWide(list) : []), ...checkTransitions(list), ...checkCameraMoves(list));
  if (list.locations) errors.push(...checkPlaceFit(list as Pick<ShotList, "shots" | "locations">));
  if (list.characters && list.subjects) errors.push(...checkPairs(list as CastList), ...checkAnimalContact(list as CastList));
  const shots = [...list.shots].sort((a, b) => a.order - b.order);
  const opposite = (a?: ScreenDirection | null, b?: ScreenDirection | null) => (a === "ltr" && b === "rtl") || (a === "rtl" && b === "ltr");
  for (const [i, b] of shots.entries()) {
    const a = shots[i - 1];
    if (b.continues && !a) errors.push(`shot ${b.id} has "continues": true but is the first shot; nothing comes before it: remove "continues"`);
    else if (b.continues && a && a.locationId !== b.locationId) errors.push(`shot ${b.id} has "continues": true but shot ${a.id} before it is in another place (${a.locationId ?? "none"} vs ${b.locationId ?? "none"}); a continuing shot picks up the previous shot's moment in the same place: remove "continues" or set the same location`);
    if (b.continues && b.timePasses) errors.push(`shot ${b.id} has both "continues" and "timePasses"; a shot that picks up the previous moment cannot also jump in time: keep one`);
    if (a && a.locationId === b.locationId && opposite(a.direction, b.direction) && b.change?.kind !== "action") {
      errors.push(`shots ${a.id} (${a.direction}) and ${b.id} (${b.direction}) follow each other in the same place moving opposite ways; keep the screen direction across the cut (set ${b.id} "direction" to "${a.direction}"), or make the reversal the action of ${b.id} (change.kind "action": they turn back)`);
    }
  }
  return errors;
}

/**
 * Planner replies without a schema (or from a different model) use free-form camera words: "eye-level",
 * "close-up", "push in", "three-quarter". Map them to our enums BEFORE validation (gallery-ice-cream-
 * kidnapper-structure failed 4 repairs on "shots.0.angle: Invalid option"). Unknown values are left as they
 * are, so Zod still reports them.
 */
const SYNONYMS: Record<string, Record<string, string>> = {
  camera: { wide: "wide", wide_shot: "wide", establishing: "wide", establishing_shot: "wide", long_shot: "wide", extreme_wide: "wide", full_shot: "wide",
    medium: "medium", medium_shot: "medium", mid: "medium", mid_shot: "medium", medium_wide: "medium", medium_close: "medium", medium_close_up: "medium", cowboy: "medium",
    close: "close", close_up: "close", closeup: "close", extreme_close_up: "close", ecu: "close", cu: "close", insert: "close", detail: "close",
    over_shoulder: "over_shoulder", over_the_shoulder: "over_shoulder", ots: "over_shoulder", over_shoulder_shot: "over_shoulder" },
  angle: { eye_level: "eye_level", eyelevel: "eye_level", eye: "eye_level", straight_on: "eye_level", neutral: "eye_level",
    low: "low", low_angle: "low", worm_s_eye: "low", worms_eye: "low", high: "high", high_angle: "high",
    overhead: "overhead", top_down: "overhead", birds_eye: "overhead", bird_s_eye: "overhead", aerial: "overhead" },
  facing: { camera: "camera", towards_camera: "camera", toward_camera: "camera", front: "camera", frontal: "camera",
    side: "side", profile: "side", three_quarter: "side", three_quarters: "side", "3_4": "side", away: "away", back: "away", away_from_camera: "away", from_behind: "away" },
  cameraMove: { static: "static", locked: "static", locked_off: "static", still: "static", none: "static", pan: "pan", tilt: "tilt",
    dolly_in: "dolly_in", push_in: "dolly_in", push: "dolly_in", dolly_out: "dolly_out", pull_out: "dolly_out", pull_back: "dolly_out",
    truck: "truck", trucking: "truck", pedestal: "pedestal", crane: "crane", jib: "crane", orbit: "orbit", arc: "orbit", helical: "helical",
    tracking: "tracking", track: "tracking", tracking_shot: "tracking", follow: "tracking", drone: "drone", aerial: "drone", handheld: "handheld", hand_held: "handheld" },
  motion: { live: "live", ambient: "ambient", still: "ambient" },
  direction: { ltr: "ltr", left_to_right: "ltr", l_r: "ltr", left_right: "ltr", rightward: "ltr", rtl: "rtl", right_to_left: "rtl", r_l: "rtl", right_left: "rtl", leftward: "rtl",
    toward: "toward", towards: "toward", toward_camera: "toward", towards_camera: "toward", toward_the_camera: "toward", towards_the_camera: "toward",
    away: "away", away_from_camera: "away", away_from_the_camera: "away", none: "", static: "", null: "" },
};
function canon(field: string, v: unknown): unknown {
  if (typeof v !== "string") return v;
  const table = SYNONYMS[field]!;
  const slug = v.trim().toLowerCase().replace(/['’]/g, "_").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const hit = table[slug] ?? table[slug.replace(/_(shot|angle|view|move)$/, "")];
  // "" in a table = no value (a direction of "none" -> null)
  return hit === "" ? null : (hit ?? v);
}
export function normalizeShotListJson(json: unknown): unknown {
  if (!json || typeof json !== "object") return json;
  const j = json as { shots?: unknown[] };
  if (!Array.isArray(j.shots)) return json;
  // a detailed script yields more than 12 locks: keep the first 12 (Script mode carries the words verbatim anyway)
  // instead of failing the whole plan on the schema (2026-11-23: "locks: Too big")
  const locks = (j as { locks?: unknown }).locks;
  const shots = j.shots.map((s) => {
    if (!s || typeof s !== "object") return s;
    const o = Object.fromEntries(Object.entries(s as Record<string, unknown>).map(([k, v]) => [k, SYNONYMS[k] ? canon(k, v) : v]));
    // a still first frame: "slowly"/"gradually" describe motion, not the instant (code strips them; no repair round)
    if (typeof o.firstFrame === "string") o.firstFrame = o.firstFrame.replace(/\s*\b(slowly|gradually)\b/gi, "").replace(/\s{2,}/g, " ").trim();
    return o;
  });
  return { ...j, ...(Array.isArray(locks) && locks.length > 12 ? { locks: locks.slice(0, 12) } : {}), shots };
}


type CastList = Pick<ShotList, "shots" | "characters" | "subjects">;
const CARRY = /\b(carry|carries|carrying|carried|ridden|rides|riding|with (?:its|the|a) rider|mounted)\b/i;
const SEPARATE = /\b(dismount\w*|climbs? (?:down|off)|gets? (?:down|off)|steps? (?:down|off)|slides? (?:down|off)|jumps? (?:down|off)|lets? go|walks? away from|leaves? the)\b/i;

/**
 * Pair locks (Desert Sunset 2026-11-22, item 5: a rider on a camel): the subject's `carries`, else read from its
 * description ("a camel carrying the rider") when it names a character or says "rider" with one character.
 */
export function pairsOf(list: Pick<ShotList, "characters" | "subjects">): { subjectId: string; characterId: string }[] {
  const out: { subjectId: string; characterId: string }[] = [];
  for (const sub of list.subjects) {
    if (sub.kind !== "animal" && sub.kind !== "vehicle") continue;
    if (sub.carries?.length) { for (const c of sub.carries) out.push({ subjectId: sub.id, characterId: c }); continue; }
    if (!CARRY.test(sub.description)) continue;
    const named = list.characters.filter((c) => new RegExp(`\\b${c.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(sub.description));
    const riders = named.length ? named : /\brider\b/i.test(sub.description) && list.characters.length === 1 ? list.characters : [];
    for (const c of riders) out.push({ subjectId: sub.id, characterId: c.id });
  }
  return out;
}

/** Every wide or medium shot that shows one of a pair shows both, unless its action separates them. */
export function checkPairs(list: CastList): string[] {
  const errors: string[] = [];
  const name = (id: string) => list.characters.find((c) => c.id === id)?.name ?? list.subjects.find((x) => x.id === id)?.name ?? id;
  for (const { subjectId, characterId } of pairsOf(list)) {
    for (const shot of list.shots) {
      if (shot.camera === "close" || SEPARATE.test(shot.action)) continue; // a detail shot may frame one of them
      const hasSub = shot.subjectIds.includes(subjectId), hasChar = shot.characterIds.includes(characterId);
      if (hasSub === hasChar) continue;
      const [shown, missing] = hasSub ? [subjectId, characterId] : [characterId, subjectId];
      errors.push(`shot ${shot.id} shows ${name(shown)} (${shown}) without ${name(missing)} (${missing}), but ${name(characterId)} rides ${name(subjectId)} in this film: add ${missing} to the shot, or say in its action that they separate (dismounts)`);
    }
  }
  return errors;
}

const CONTACT = /\b(beside|alongside|next to|side by side|leads?|leading|walks? with|pets?|petting|strok\w*|touch\w*|hugs?|hugging|holds? (?:the|its) (?:reins|rope|lead|halter)|feeds?|feeding|pats?|patting|hand on)\b/i;

/**
 * Item 6 (Desert Sunset s7/s8: Wan merged a man walking beside a camel into one body): a person in close
 * contact with an animal they are not riding is a repair. Riding, the animal alone or a clear gap are fine.
 */
export function checkAnimalContact(list: CastList): string[] {
  const pairs = pairsOf(list);
  const errors: string[] = [];
  for (const shot of list.shots) {
    if (!shot.characterIds.length || !CONTACT.test(shot.action)) continue;
    // a reflection, or a creature in the sky above the person, is not body contact (2026-11-23: "the manta's reflection
    // gliding alongside her" was sent back for repair)
    if (/\breflection\b|\bin the sky\b|\boverhead\b|\babove (?:her|him|them)\b|\bshadow\b/i.test(shot.action)) continue;
    for (const aid of shot.subjectIds) {
      const animal = list.subjects.find((x) => x.id === aid && x.kind === "animal");
      if (!animal) continue;
      // a rider on this animal is not "in contact" unless the action separates them (then they stand beside it)
      const separated = SEPARATE.test(shot.action);
      const walkers = shot.characterIds.filter((c) => separated || !pairs.some((p) => p.subjectId === aid && p.characterId === c));
      if (!walkers.length) continue;
      const who = walkers.map((c) => list.characters.find((x) => x.id === c)?.name ?? c).join(", ");
      errors.push(`shot ${shot.id} has ${who} in close contact with ${animal.name} ("${CONTACT.exec(shot.action)![0]}"): the video model merges bodies that touch. Put the person on the animal, the animal alone, or a clear gap of several body lengths, and say which in the action`);
    }
  }
  return errors;
}


export const FACES_CAMERA = /\b(front(?:al)?(?:[- ]on)? (?:angle|view)|from the front|facing (?:the )?(?:camera|lens|viewer)|faces (?:the )?(?:camera|lens)|head-on|straight-on|frontal)\b/i;

/**
 * Eye lines (Shayan 2026-11-22, prevention first): a person in a close or medium shot faces three-quarter or
 * profile and looks at something NAMED (the horizon, an object, the other person). A face to the camera only
 * when the idea or the shot asks for a look into the lens (a talking-to-camera ad). Ridge at Dawn s3 planned a
 * front-angle close-up and the image stared into the lens; flash-lite could not catch it.
 */
export function checkEyeLines(list: Pick<ShotList, "shots" | "characters">, userText: string): string[] {
  const errors: string[] = [];
  for (const shot of list.shots) {
    if (!shot.characterIds.length || (shot.camera !== "close" && shot.camera !== "medium")) continue;
    const text = `${shot.firstFrame ?? ""} ${shot.action}`;
    if (asksForCameraLook(userText) || asksForCameraLook(text)) continue;
    const who = shot.characterIds.map((c) => list.characters.find((x) => x.id === c)?.name ?? c).join(" and ");
    if (shot.facing === "camera" || FACES_CAMERA.test(shot.firstFrame ?? "")) {
      errors.push(`shot ${shot.id} is a ${shot.camera} shot where ${who} faces the camera: the video model then looks into the lens. Use three-quarter or profile (set "facing" to "side", say "three-quarter view" or "in profile" in firstFrame, no "front angle") and name what ${who} looks at`);
    }
    // a missing eye-line target is NOT a repair (a real planner reply left it out in 10 of 14 shots: repairs would
    // fail plans); the planner prompt asks for it and the keyframe prompt falls back to eyeLineFor's default
  }
  return errors;
}


/** D8: public places (where people normally are). */
const PLACE_NOUNS = "streets?|alley(?:way)?s?|roads?|avenues?|boulevards?|crosswalks?|crossings?|sidewalks?|pavements?|plazas?|squares?|piazzas?|markets?|bazaars?|stations?|platforms?|subway|metro|underground|terminals?|airports?|bus(?:es)?|trams?|trains?|carriages?|ferry|ferries|malls?|shops?|caf(?:e|é)s?|restaurants?|bars?|diners?|parks?|promenades?|boardwalks?|piers?|harbou?rs?|beach(?:es)?|downtown|city|town|village|neighbou?rhood|intersections?|traffic|stadiums?|concourses?|lobby|lobbies";
/** D8: "nobody here" wording (never about an object: "an empty cup" is fine). */
const NOBODY = /\b(deserted|desolate|lifeless|uninhabited|unpopulated|no one|nobody|no people|not a soul|no other people|no pedestrians|no passers-?by|no traffic|devoid of (?:people|life)|completely alone|all alone)\b/i;
/** "empty / vacant / abandoned" only next to the place itself ("an empty street", "the platform is empty"). */
const EMPTY_PLACE = new RegExp(`\\b(?:(?:empty|vacant|abandoned)\\s+(?:[\\w-]+\\s+){0,2}(?:${PLACE_NOUNS})|(?:${PLACE_NOUNS})\\s+(?:[\\w-]+\\s+){0,3}(?:empty|vacant|abandoned))\\b`, "i");
const emptyWords = (t: string): string | undefined => NOBODY.exec(t)?.[0] ?? EMPTY_PLACE.exec(t)?.[0];
/**
 * D8 (Shayan 2026-11-23, DROP IN): the planner never makes a public place (street, plaza, market, station, bus...)
 * "empty" / "deserted" unless the user's own text says so: real places have life in them. A repair (planner loop):
 * flags a location or a shot that pairs a public place with "nobody here" wording the user never wrote.
 */
export function checkEmptyPublicPlaces(list: Pick<ShotList, "shots" | "locations">, userText: string): string[] {
  if (saysAlone(userText) || NOBODY.test(userText)) return [];
  const errors: string[] = [];
  const flag = (what: string, text: string, place: string) => {
    const e = emptyWords(text);
    if (e && (isPublicPlace(place) || EMPTY_PLACE.test(text))) errors.push(`${what} makes a public place empty ("${e}"), but the user never asked for that: streets, squares, markets, stations and buses have everyday life (people passing, traffic, open shops); describe it as it normally is, without "${e}"`);
  };
  for (const l of list.locations) flag(`location ${l.id}`, `${l.name}. ${l.description}`, `${l.name} ${l.description}`);
  for (const s of list.shots) {
    const loc = list.locations.find((l) => l.id === s.locationId);
    const own = `${s.firstFrame ?? ""}. ${s.action}`;
    flag(`shot ${s.id}`, own, `${own} ${loc ? `${loc.name} ${loc.description}` : ""}`);
  }
  return errors;
}

/** Kinds of place a shot can be set in (general nouns; one group = one kind of place). */
const PLACE_GROUPS: [string, RegExp][] = ([
  ["sea cliff", /\b(sea )?cliffs?\b/], ["beach", /\b(beach|shore|coast(line)?)\b/], ["forest", /\b(forest|woods|woodland)\b/],
  ["lake", /\b(frozen )?lakes?\b/], ["river", /\b(river|stream|creek)\b/], ["mountain pass", /\b(mountain )?pass\b/],
  ["summit", /\b(summit|peak|ridge)\b/], ["desert", /\b(desert|dunes?)\b/], ["salt flat", /\bsalt flats?\b/],
  ["meadow", /\b(meadow|field|prairie)\b/], ["garden", /\bgarden\b/], ["house", /\b(house|cottage|cabin|hut|home)\b/],
  ["room", /\b(room|kitchen|bedroom|hall(way)?)\b/], ["street", /\b(street|alley|road|avenue)\b/], ["market", /\b(market|bazaar)\b/],
  ["bridge", /\bbridge\b/], ["cave", /\bcaves?\b/], ["valley", /\b(valley|canyon|gorge)\b/], ["glacier", /\b(glacier|ice field|tundra)\b/],
  ["harbour", /\b(harbou?r|pier|dock|port)\b/], ["station", /\b(station|platform)\b/], ["temple", /\b(temple|church|shrine|castle)\b/],
] as [string, RegExp][]).map(([n, r]) => [n, new RegExp(r.source, "i")]);
export const placeKinds = (text: string): string[] => placesIn(text);
const placesIn = (text: string) => PLACE_GROUPS.filter(([, r]) => r.test(text)).map(([n]) => n);
const SEVERAL = /\b(transition\w*|then|followed by|gives? way to|leading (in)?to|later|and finally)\b/i;
/** The setting clause of a first frame: what comes after "stands at / in / on / before / outside / near ..." */
const SETTING = /\b(?:at|in|on|before|outside|inside|near|beside|by|across|through|along)\s+(?:the\s+|a\s+|an\s+)?(?:edge of (?:a|the)\s+)?([^,.;]{3,60})/gi;

/**
 * Part A1/C (Lantern Keeper 2026-11-22): one location per place. The planner merged a salt flat, a snowy pass, a sea
 * cliff and a pine forest into ONE location, so its one plate (a snowy lake) anchored every shot; a shot with no
 * location lost the scene light. Repairs: a location that describes several places is split; a shot set in a place
 * its location does not describe gets its own location; a shot with people always has a location.
 */
export function checkPlaceFit(list: Pick<ShotList, "shots" | "locations">): string[] {
  const errors: string[] = [];
  for (const l of list.locations) {
    const kinds = placesIn(`${l.name} ${l.description}`);
    if (kinds.length >= 2 && SEVERAL.test(l.description)) errors.push(`location ${l.id} "${l.name}" describes several places (${kinds.join(", ")}): make one location per place, each with its own description, and set each shot in its own place`);
  }
  for (const shot of list.shots) {
    const loc = list.locations.find((l) => l.id === shot.locationId);
    if (!loc) {
      if (list.locations.length && (shot.characterIds.length || shot.subjectIds.length)) errors.push(`shot ${shot.id} has no location: give it one ("locationId"), a new one if it is a new place, so it gets that place and its light`);
      continue;
    }
    const here = new Set(placesIn(`${loc.name} ${loc.description}`));
    const settings = [...(shot.firstFrame ?? "").matchAll(SETTING)].map((m) => m[1]!);
    const named = [...new Set(settings.flatMap(placesIn))].filter((k) => !here.has(k));
    if (here.size && named.length) errors.push(`shot ${shot.id} is set at a ${named[0]} but its location ${loc.id} "${loc.name}" is ${[...here].join(" / ")}: give the shot a location for that place (a new location if needed)`);
  }
  return errors;
}
