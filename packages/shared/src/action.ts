import { z } from "zod";

/**
 * Action motion (docs/research/ACTION_MOTION_RESEARCH.md, docs/ACTION_MOTION_PLAN.md): one CONTACT MOMENT per action
 * shot. The cut, the speed ramp, the shake / zoom punch / flash, the shutter and the hit sound all key off that one
 * timestamp. The plan says where contact should happen (spec.contact); the editor measures where it really happens
 * (the motion peak near the planned point) and every later step reads the measured ContactMoment.
 *
 * Numbers marked TUNING are not sourced (the research found no published value): start values to calibrate on real
 * clips, never facts.
 */

/** A fight / stunt is built from separate single-beat shots (one strike per clip; Seedance fight guide, the report). */
export const ACTION_BEATS = ["setup", "attack", "impact", "reaction", "reset"] as const;
export type ActionBeat = (typeof ACTION_BEATS)[number];

/** What kind of hit lands: picks the sound bank and how hard the impact effects are. */
export const HIT_KINDS = ["punch", "kick", "body", "weapon", "prop", "landing", "crash", "explosion"] as const;
export type HitKind = (typeof HIT_KINDS)[number];

/** The plan's contact: what touches what, roughly when (fraction of the clip), and what kind of hit it is. */
export const ContactPlanSchema = z.object({
  what: z.string().min(1).max(160), // "the fist meets the pad", "his boots hit the wet roof"
  at: z.number().min(0).max(1).optional(), // planned point in the clip (0 = first frame, 1 = last); default ACTION_TUNING.plannedAt
  hit: z.enum(HIT_KINDS).optional(),
  hero: z.boolean().optional(), // the film's biggest hit: sub-bass layer, the longest ramp, the silence dip before it
});
export type ContactPlan = z.infer<typeof ContactPlanSchema>;

/** Where contact really happens in one clip (measured by the editor; falls back to the plan). */
export interface ContactMoment {
  shotId: string;
  clipSec: number; // in the clip's own (source) seconds
  source: "flow" | "plan";
  strength: number; // 0-1: how sharp the motion peak is against the clip's median motion (1 = a clear spike)
  hit?: HitKind;
  hero?: boolean;
}

/** Contact moved to film time by the EDL (sound and effects read these). */
export interface FilmContact { shotId: string; filmSec: number; strength: number; hit?: HitKind; hero?: boolean }

/** Speed-ramp shapes (Higgsfield's preset names, built here from a speed curve). */
export const RAMP_SHAPES = ["impact", "flash_in", "bullet"] as const;
export type RampShape = (typeof RAMP_SHAPES)[number];
export interface SpeedRamp {
  shape: RampShape;
  slowTo: number; // the slowest speed reached (0.3 = 30 %)
  leadSec: number; // source seconds before contact where the slow-down starts
  holdSec: number; // source seconds held at slowTo around contact
  tailSec: number; // source seconds after the hold to get back to 1x
}

/** Shutter angle in degrees: 180 = normal, 90 = gritty combat, 45 = staccato war / chaos peaks, 270-360 = speed smear. */
export const SHUTTER_ANGLES = [45, 90, 180, 270, 360] as const;
export type ShutterAngle = (typeof SHUTTER_ANGLES)[number];

/** Average shot length targets (the report: Bourne ~2 s, Fury Road ~2.6 s, action genre 4.0 s). */
export const ASL_PROFILES = { readable: [3, 4], visceral: [1.8, 2.6] } as const;
export type AslProfile = keyof typeof ASL_PROFILES;

export const ACTION_TUNING = {
  plannedAt: 0.55, // TUNING: where contact sits in a clip when the plan gives no `at`
  searchSec: 0.9, // TUNING: the measured peak must lie within this many seconds of the planned point
  minStrength: 0.25, // TUNING: below this the flow peak is not trusted and the plan's point is used
  holdAfterContactFrames: 3, // TUNING (report: "start at 2-4 frames, not sourced"): frames shown after contact before a cut
  minCutSec: 0.5, // no cut under 0.5 s outside flash bursts (report item 7)
  whooshLeadSec: [0.1, 0.3] as const, // TUNING (report: inference): whoosh pre-roll before the hit
  silenceBeforeHeroSec: 0.25, // TUNING: silence dip before the biggest hit (Sound on Sound: "a beat of silence")
} as const;

/** Shutter for a shot: the report's mapping (Saving Private Ryan 45/90 deg, 180 default, smear for speed). Pure. */
export function shutterFor(o: { intensity?: "calm" | "brisk" | "fast"; beat?: ActionBeat; style?: string; speedSmear?: boolean }): ShutterAngle {
  if (o.speedSmear) return 270;
  if (o.style === "action" && (o.beat === "impact" || o.beat === "attack")) return o.intensity === "fast" ? 45 : 90;
  if (o.intensity === "fast" && o.style === "action") return 90;
  return 180;
}

/**
 * Find the contact moment in one clip from its per-step motion (motion[i] = how much frame i+1 differs from frame i,
 * any unit: luma % or flow px). Looks for the sharpest motion peak within ACTION_TUNING.searchSec of the planned point;
 * a weak peak (strength < minStrength) falls back to the plan's point. Pure.
 */
export function findContact(motion: readonly number[], fps: number, o: { shotId: string; plan?: ContactPlan; clipSec?: number }): ContactMoment {
  const frames = motion.length + 1;
  const clipSec = o.clipSec ?? frames / fps;
  const at = o.plan?.at ?? ACTION_TUNING.plannedAt;
  const planned = Math.min(clipSec, Math.max(0, at * clipSec));
  const base = { shotId: o.shotId, ...(o.plan?.hit ? { hit: o.plan.hit } : {}), ...(o.plan?.hero ? { hero: true } : {}) };
  if (motion.length < 3) return { ...base, clipSec: planned, source: "plan", strength: 0 };
  const sorted = [...motion].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] || 1e-6;
  const lo = Math.max(0, Math.floor((planned - ACTION_TUNING.searchSec) * fps) - 1);
  const hi = Math.min(motion.length - 1, Math.ceil((planned + ACTION_TUNING.searchSec) * fps) - 1);
  let best = lo;
  for (let i = lo; i <= hi; i++) if (motion[i]! > motion[best]! || (motion[i] === motion[best] && Math.abs(i - planned * fps) < Math.abs(best - planned * fps))) best = i;
  // a peak 4x the clip's median motion = strength 1; equal to the median = 0
  const strength = Math.max(0, Math.min(1, (motion[best]! / Math.max(median, 1e-6) - 1) / 3));
  if (strength < ACTION_TUNING.minStrength) return { ...base, clipSec: planned, source: "plan", strength };
  return { ...base, clipSec: Math.min(clipSec, (best + 1) / fps), source: "flow", strength };
}

/**
 * Shayan 2026-11-25: the hit treatment (contact cuts, impact effects, hit sound) only on a REAL hit, never at random:
 * speed alone (running, skating, a fast camera, intensity "fast") is not a hit. A shot is a contact shot when the plan
 * gives it `spec.contact`, or its action words name a hit below. First match wins (order = most specific first).
 */
export const HIT_WORDS: readonly (readonly [RegExp, HitKind])[] = [
  [/\b(explod(?:es|ed|ing)|explosion|detonat(?:es|ed|ing|ion))\b/i, "explosion"],
  [/\b(crash(?:es|ed|ing)? into|collid(?:es|ed|ing)|smash(?:es|ed|ing)? into|rams? into)\b/i, "crash"],
  [/\b(punch(?:es|ed|ing)?|jabs?|jabbed|uppercuts?|haymaker|slaps?|slapped|elbows? (?:him|her|them)|headbutts?)\b/i, "punch"],
  [/\b(kick(?:s|ed|ing)? (?:him|her|them|the (?:man|woman|guy|attacker|door|bag|pad))|roundhouse|knees? (?:him|her|them)|stomps? on)\b/i, "kick"],
  [/\b(tackl(?:es|ed|ing)|body[- ]?slams?|shoulder[- ]charg(?:es|ed|ing)|(?:throws?|threw|thrown|slams?) (?:him|her|them) (?:to|into|onto|against|down))\b/i, "body"],
  [/\b(swords? clash|blades? clash|parr(?:ies|ied|y)|(?:swings?|strikes?) (?:the |a |his |her )?(?:sword|blade|bat|baton|staff|club|axe))\b/i, "weapon"],
  [/\b(lands? hard|slams? into the (?:ground|floor|wall)|hits the (?:ground|floor|water|wall)|crash(?:es)? (?:down|onto the ground))\b/i, "landing"],
  [/\b(strikes? (?:him|her|them)|hits? (?:him|her|them)|blocks? the (?:punch|kick|blow|strike))\b/i, "punch"],
] as const;

/** The hit the action words name, if any. Pure. */
export function hitIn(action: string | undefined): { what: string; hit: HitKind } | undefined {
  if (!action) return undefined;
  for (const [re, hit] of HIT_WORDS) {
    const m = re.exec(action);
    if (m) return { what: m[0], hit };
  }
  return undefined;
}

/** The shot's contact: the plan's, else one derived from hit words in the action, else none (no hit treatment). Pure. */
export function contactOf(spec: { contact?: ContactPlan; action?: string } | undefined, action?: string): ContactPlan | undefined {
  if (spec?.contact) return spec.contact;
  const h = hitIn(spec?.action) ?? hitIn(action);
  return h ? { what: h.what, hit: h.hit } : undefined;
}
