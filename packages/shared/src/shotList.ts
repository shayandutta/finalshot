import { z } from "zod";
import { CAMERA_MOVES, CAMERAS } from "./nodeTypes";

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
});
export type Appearance = z.infer<typeof AppearanceSchema>;

const Character = Entity.extend({ appearance: AppearanceSchema });

/** A place, with its own light and whether it is indoors (no fixed lighting phrase: ROADMAP R2). */
const Location = Entity.extend({
  interior: z.boolean().optional(),
  light: z.string().max(300).optional(),
});

/** One line for tooltips and prompts. */
export function appearanceText(a: Appearance): string {
  return `Face: ${a.face}. Hair: ${a.hair}. Build: ${a.build}. Outfit: ${a.outfit}. Footwear: ${a.footwear}.`;
}

/** What a character_sheet node is generated from: name, description, then the locked appearance. */
export function characterDescription(c: { name: string; description: string; appearance?: Appearance }): string {
  return c.appearance ? `${c.name}: ${c.description} ${appearanceText(c.appearance)}` : `${c.name}: ${c.description}`;
}

export const ShotSchema = z.object({
  id: z.string().min(1).max(40),
  order: z.number().int().min(1),
  characterIds: z.array(z.string()),
  locationId: z.string().nullable(),
  action: z.string().min(1).max(600),
  camera: z.enum(CAMERAS),
  // what the camera does, apart from what the people do (ViMax motion_desc split)
  cameraMove: z.enum(CAMERA_MOVES).default("static"),
  cameraMoveText: z.string().max(300).optional(), // the user's own camera words, copied unchanged
  durationSec: z.number().int().min(3).max(8),
  // live = real action (walking, eating, handing over) -> video model; ambient = mood, establishing,
  // reaction, stillness -> a living still made in seconds for $0 (QUICKSTART_MASTERPLAN §5.5-5.6)
  motion: z.enum(["live", "ambient"]).default("live"),
});

export const ShotListSchema = z.object({
  title: z.string().min(1).max(200),
  logline: z.string().max(500).optional(), // one or two sentences for the plan card
  // real, identifiable people the idea asks to show (we only make films with fictional people)
  realPeople: z.array(z.string().min(1).max(80)).max(10).default([]),
  characters: z.array(Character).min(1).max(4),
  locations: z.array(Location).min(1).max(3),
  shots: z.array(ShotSchema).min(1).max(10),
});

export type ShotList = z.infer<typeof ShotListSchema>;
export type Shot = z.infer<typeof ShotSchema>;

export const MAX_FILM_SECONDS = 60;

/**
 * Checks Zod cannot express (SPEC §6.2). Returns a list of problems; empty
 * means valid. These messages are fed back to the LLM in the repair loop,
 * so they are written as instructions it can act on.
 */
export function checkShotList(list: ShotList): string[] {
  const errors: string[] = [];
  const charIds = new Set(list.characters.map((c) => c.id));
  const locIds = new Set(list.locations.map((l) => l.id));

  const dupes = (ids: string[]) => ids.filter((id, i) => ids.indexOf(id) !== i);
  for (const [what, ids] of [["character", list.characters.map((c) => c.id)], ["location", list.locations.map((l) => l.id)], ["shot", list.shots.map((s) => s.id)]] as const) {
    for (const d of new Set(dupes([...ids]))) errors.push(`${what} id "${d}" is used more than once; ids must be unique`);
  }

  for (const shot of list.shots) {
    // R6: the main subject is never a still; ambient (living still) is only for shots without people
    if (shot.motion === "ambient" && shot.characterIds.length > 0) errors.push(`shot ${shot.id} is "ambient" but shows ${shot.characterIds.join(", ")}; a shot with people must be "live" (ambient is only for places and things without people)`);
    for (const c of shot.characterIds) {
      if (!charIds.has(c)) errors.push(`shot ${shot.id} uses character id "${c}" which is not in characters`);
    }
    if (shot.locationId !== null && !locIds.has(shot.locationId)) {
      errors.push(`shot ${shot.id} uses location id "${shot.locationId}" which is not in locations (use null for none)`);
    }
  }

  errors.push(...checkAppearance(list));

  // R2: an open-air place never gets indoor words (the old fixed "window light" turned a cliff into a room)
  for (const l of list.locations) {
    const indoor = INDOOR_WORDS.exec(`${l.description} ${l.light ?? ""}`);
    if (l.interior === false && indoor) errors.push(`location ${l.id} is outdoors (interior: false) but says "${indoor[0]}"; describe open-air surroundings and natural light only`);
  }

  const orders = list.shots.map((s) => s.order).sort((a, b) => a - b);
  if (orders.some((o, i) => o !== i + 1)) {
    errors.push(`shot "order" values must be unique and run 1..${list.shots.length} with no gaps (got ${orders.join(", ")})`);
  }

  const total = list.shots.reduce((sum, s) => sum + s.durationSec, 0);
  if (total > MAX_FILM_SECONDS) errors.push(`total duration is ${total}s; it must be at most ${MAX_FILM_SECONDS}s`);
  return errors;
}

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

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The length the user picked, +/- 10% (QUICKSTART_MASTERPLAN §4: 10s -> 9..11s). */
export function targetRange(targetSec: number): { min: number; max: number } {
  return { min: Math.floor(targetSec * 0.9), max: Math.ceil(targetSec * 1.1) };
}

/**
 * Quickstart chat: the shots must add up to (about) the length the user chose. `clipSec` = the
 * video model's native clip length (R7: 5 s on Wan 2.2): every live shot must be exactly that long.
 */
export function checkTargetLength(list: ShotList, targetSec: number, clipSec?: number): string[] {
  const errors: string[] = [];
  const total = list.shots.reduce((s, x) => s + x.durationSec, 0);
  const { min, max } = targetRange(targetSec);
  if (clipSec) {
    const off = list.shots.filter((s) => s.motion !== "ambient" && s.durationSec !== clipSec);
    if (off.length) errors.push(`live shots ${off.map((s) => s.id).join(", ")} must each be exactly ${clipSec}s (the video model's native clip length); use fewer, longer shots, e.g. ${Math.max(1, Math.round(targetSec / clipSec))} x ${clipSec}s for ${targetSec}s`);
  }
  if (total < min || total > max) errors.push(`the shots add up to ${total}s but the user asked for about ${targetSec}s; change the number of shots so the total is between ${min} and ${max}s`);
  return errors;
}

/** What the video provider will really deliver per clip (free Kaggle caps clips; Seedance needs 4-15s). */
export interface OutputLimits { mode: "mock" | "free" | "paid"; maxClipSec: number | null; smokeClipSec: number | null; minClipSec: number }

export function deliveredSeconds(list: Pick<ShotList, "shots">, limits: OutputLimits): number {
  const clip = (d: number) => limits.smokeClipSec ?? Math.max(limits.minClipSec, limits.maxClipSec ? Math.min(d, limits.maxClipSec) : d);
  // ambient shots are living stills, rendered locally at full length: no provider cap applies
  return Math.round(list.shots.reduce((s, x) => s + ((x as { motion?: string }).motion === "ambient" ? x.durationSec : clip(x.durationSec)), 0) * 10) / 10;
}

/** Plan card numbers: estimated $ (0 on free tiers) and minutes, from our own past runs when we have them. */
export interface PlanEstimate {
  usd: number; free: boolean; minutes: number; basis: "history" | "default"; runs: number;
  credits?: number; // follow-up plans: only what regenerates
  regenerate?: number; // follow-up: nodes that will be generated (new or changed)
  reused?: number; // follow-up: nodes whose outputs are reused as they are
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
