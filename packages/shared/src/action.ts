import { z } from "zod";

/**
 * Action motion (docs/research/ACTION_MOTION_RESEARCH.md, docs/ACTION_MOTION_PLAN.md): one CONTACT MOMENT per action
 * shot. The cut, the speed ramp, the shutter and the hit sound all key off that one timestamp (no shake / zoom punch /
 * flash: deleted, Shayan 2026-11-26). The plan says where contact should happen (spec.contact); the editor measures where it really happens
 * (the motion peak near the planned point) and every later step reads the measured ContactMoment.
 *
 * Numbers marked TUNING are not sourced (the research found no published value): start values to calibrate on real
 * clips, never facts.
 */

/** A fight / stunt is built from separate single-beat shots (one strike per clip; Seedance fight guide, the report). */
export const ACTION_BEATS = ["setup", "attack", "impact", "reaction", "reset"] as const;
export type ActionBeat = (typeof ACTION_BEATS)[number];

/** What kind of hit lands: picks the sound bank. */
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
 * Shayan 2026-11-25: the hit treatment (contact cuts, hit sound) only on a REAL hit, never at random:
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

/* ------------------------------------------------------------------------------------------------------------------
 * The "action" plan style (research item 7): choreography as separate single-beat shots, checked in the planner's
 * repair loop. Structural types only (shotSpec.ts imports this file).
 * ---------------------------------------------------------------------------------------------------------------- */

type ActionShot = {
  id: string;
  order: number;
  action: string;
  characterIds: string[];
  weight?: number;
  spec?: { beat?: ActionBeat; contact?: ContactPlan; size?: string; third?: string; facing?: string; cameraHeight?: string; intensity?: string; cutSec?: number; userFields?: string[] };
};
type ActionPlan = { style?: string; characters?: { id: string }[]; shots: ActionShot[] };

/** Exaggerated moves the video models morph (Seedance fight guide: "fast roundhouse kick", not "explosive spinning jumping kick"). */
export const OVERBLOWN_MOVES = /\b(explosive|superhuman|spinning (?:jump(?:ing)?|flying|aerial)\w*|jump(?:ing)? spinning|flying (?:kick|knee|punch)|back ?flips?|front ?flips?|somersaults?|cartwheels?|540|720|360[- ]degree (?:kick|spin)|in mid-?air for)\b/i;
/** Hits that need the two fighters in the frame on their first angle (a landing, crash or explosion is one body / one place). */
const TWO_BODY_HITS: readonly HitKind[] = ["punch", "kick", "body", "weapon"];
const BEST_ANGLE_SIZES = ["medium_wide", "wide", "medium"];
/** The impact cut must let the hit land (Jackie Chan: never cut on the exact frame of impact). TUNING. */
export const IMPACT_MIN_CUT_SEC = 1.5;

/** Every hit an action line names (HIT_WORDS matches, de-duplicated by position). Pure. */
export function hitsIn(action: string): string[] {
  const found: { at: number; end: number; text: string }[] = [];
  for (const [re] of HIT_WORDS) {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    for (const m of action.matchAll(g)) {
      const at = m.index!, end = at + m[0].length;
      if (!found.some((f) => at < f.end && end > f.at)) found.push({ at, end, text: m[0] });
    }
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.text);
}

const sameBlow = (a?: ContactPlan, b?: ContactPlan) => !!a && !!b && a.what.trim().toLowerCase() === b.what.trim().toLowerCase();

/**
 * Action-style plan checks (only for style "action"). Messages are instructions the planner can act on:
 * - one strike per shot (one hit named in the action);
 * - a shot that names a hit is a hit shot: "spec.contact" + "spec.beat" "impact"; contact only on attack / impact beats
 *   (the real-hit-only rule: never on a reaction, never for speed alone);
 * - attack -> impact -> reaction: an impact follows its attack (or the same blow's first angle: a double hit), a
 *   reaction follows the last angle of a blow;
 * - a double hit = the same blow (same contact.what) from a second angle (another size, camera height or facing);
 * - the first angle of a two-body hit is the best angle: medium-wide (wide or medium) with both fighters in the frame;
 * - centred in fast passages (attack / impact / intensity fast): "spec.third": "centre";
 * - skewed lengths, never constant; the impact shot lets the hit land (cutSec >= 1.5 s);
 * - moderated moves (no flips, flying spinning kicks, "explosive").
 * A field the user edited on the card is never reported (the edit lock).
 */
export function checkAction(list: ActionPlan): string[] {
  if (list.style !== "action") return [];
  const shots = [...list.shots].sort((a, b) => a.order - b.order);
  const errors: string[] = [];
  const locked = (s: ActionShot, f: string) => !!s.spec?.userFields?.includes(f);
  const people = (list.characters ?? []).length;
  for (const [i, s] of shots.entries()) {
    const beat = s.spec?.beat;
    const contact = s.spec?.contact;
    const hits = hitsIn(s.action);
    const prev = shots[i - 1], next = shots[i + 1];
    if (hits.length > 1) errors.push(`action style: shot ${s.id} has ${hits.length} strikes ("${hits.join('", "')}"); ONE strike per shot: split it into separate attack / impact / reaction shots`);
    if (hits.length && !contact && !locked(s, "contact")) errors.push(`action style: shot ${s.id} lands a hit ("${hits[0]}") but has no "spec.contact": add {"what": "<what touches what>", "at": 0.4 to 0.7, "hit": "punch|kick|body|weapon|prop|landing|crash|explosion"} and "spec.beat": "impact"`);
    if (contact && beat !== "attack" && beat !== "impact" && !locked(s, "beat")) errors.push(`action style: shot ${s.id} plans a contact ("${contact.what}") but its "spec.beat" is ${beat ? `"${beat}"` : "missing"}; a hit shot is "impact" (or "attack" when the wind-up already connects): contact belongs only where the blow lands`);
    if (beat === "impact" && !contact && !locked(s, "contact")) errors.push(`action style: shot ${s.id} is an "impact" beat with no "spec.contact"; say what touches what ("the fist meets his jaw") and roughly when ("at": 0.4 to 0.7)`);
    if (beat === "impact") {
      const doubleHit = prev?.spec?.beat === "impact" && sameBlow(prev.spec.contact, contact);
      if (doubleHit) {
        const p = prev!.spec!, q = s.spec!;
        if (p.size === q.size && p.cameraHeight === q.cameraHeight && p.facing === q.facing) errors.push(`action style: shots ${prev!.id} and ${s.id} show the same blow twice (a double hit) from the same angle; the second angle needs another "spec.size", "spec.cameraHeight" or "spec.facing"`);
      } else if (prev?.spec?.beat !== "attack") errors.push(`action style: impact shot ${s.id} has no attack before it; put the wind-up in its own "attack" shot right before it (attack -> impact -> reaction), or make it the second angle of the previous impact (the same "contact.what")`);
      const lastAngle = !(next?.spec?.beat === "impact" && sameBlow(contact, next.spec.contact));
      if (lastAngle && next && next.spec?.beat !== "reaction") errors.push(`action style: after the hit in shot ${s.id} comes a "reaction" shot (the blow's effect: he staggers back, she flinches); make shot ${next.id} the reaction ("spec.beat": "reaction")`);
      if (lastAngle && !next) errors.push(`action style: the film ends on the hit in shot ${s.id}; add a "reaction" shot after it`);
      // the best angle (John Wick: "the best throw with the best angle to see it from"): the blow's first angle shows both
      const hit = contact?.hit;
      if (!doubleHit && people >= 2 && (!hit || TWO_BODY_HITS.includes(hit))) {
        if (s.characterIds.length < 2 && !locked(s, "characterIds")) errors.push(`action style: impact shot ${s.id} is the blow's first angle: show attacker and target together in one frame (both in "characterIds"); a close second angle can follow as a double hit`);
        if (s.spec?.size && !BEST_ANGLE_SIZES.includes(s.spec.size) && !locked(s, "size")) errors.push(`action style: impact shot ${s.id} is "${s.spec.size}"; the blow's first angle is the best angle: "medium_wide" (or wide / medium) with both people and the contact readable`);
      }
      if (s.spec?.cutSec !== undefined && s.spec.cutSec < IMPACT_MIN_CUT_SEC && !locked(s, "cutSec")) errors.push(`action style: impact shot ${s.id} is cut to ${s.spec.cutSec} s; let the hit land: "spec.cutSec" of at least ${IMPACT_MIN_CUT_SEC}`);
    }
    if (beat === "attack" && next?.spec?.beat !== "impact" && !contact) errors.push(`action style: attack shot ${s.id} is not followed by its impact; the next shot is the "impact" (the blow landing), then the reaction`);
    const fast = beat === "attack" || beat === "impact" || s.spec?.intensity === "fast";
    if (fast && s.spec?.third && s.spec.third !== "centre" && !locked(s, "third")) errors.push(`action style: shot ${s.id} is a fast passage; keep the subject centred ("spec.third": "centre") so the fast cut stays readable`);
    const over = OVERBLOWN_MOVES.exec(s.action);
    if (over) errors.push(`action style: shot ${s.id} asks for "${over[0]}"; moderate the move (a fast roundhouse kick, a hard right cross, a shoulder charge): the video model morphs exaggerated moves`);
  }
  // skewed lengths, never constant (shot-length sequences approach 1/f: fast runs and slow runs)
  if (shots.length >= 3) {
    const lengths = shots.map((s) => (s.spec?.cutSec !== undefined ? `c${s.spec.cutSec}` : `w${s.weight ?? 1}`));
    if (new Set(lengths).size === 1) errors.push(`action style: every shot has the same length; vary it (a skewed rhythm: runs of 2 to 3 s cuts with "spec.cutSec", a longer 4 s hold on the establishing wide and the payoff; "weight" 1 to 3)`);
  }
  if (!shots.some((s) => s.spec?.beat)) errors.push('action style: plan the choreography beats: give the fight / stunt shots "spec.beat" (setup, attack, impact, reaction, reset)');
  return errors;
}

/* ------------------------------------------------------------------------------------------------------------------
 * Fast-action prompt wording (research item 8). Only for an action-style shot that is fast, an attack / impact beat or
 * has a real contact (the plan's spec.contact or named hit words). The impact words need a real hit, never speed alone.
 * ---------------------------------------------------------------------------------------------------------------- */

type WordingSpec = { style?: string; intensity?: string; beat?: ActionBeat; contact?: ContactPlan; action?: string };

/** The shot gets the fast-action wording. Pure. */
export function fastActionShot(spec: WordingSpec): boolean {
  if (spec.style !== "action") return false;
  return spec.intensity === "fast" || spec.beat === "attack" || spec.beat === "impact" || !!contactOf(spec);
}

/** A camera phrase without "slowly" / "slow" (the move tables say "slowly" for most moves: the slow-mo look). Pure. */
export function fastMoveWords(words: string): string {
  return words
    .replace(/\bslowly and steadily\b/gi, "steadily")
    .replace(/\bslow, steady\b/gi, "steady")
    .replace(/\s*\bslowly\b/gi, "")
    .replace(/\bslow\s+/gi, "")
    .replace(/\s{2,}/g, " ")
    .replace(/^([a-z])/, (c) => c.toUpperCase())
    .trim();
}

/** Words that make a fast shot float (VDOBloom / Rasgo: remove "cinematic / dreamy / slow"). */
export const SLOW_WORDS = /\b(?:cinematic|dreamy|dreamlike|ethereal|slow[- ]motion|slow[- ]mo|slowly|slow|gentle|gently|languid|floaty|serene|graceful(?:ly)?)\b/gi;

/** A prompt with the slow / dreamy / cinematic words taken out (the commas and spaces they leave tidied). Pure. */
export function stripSlowWords(text: string): string {
  return text
    .replace(SLOW_WORDS, "")
    .replace(/\(\s*\)/g, "")
    .replace(/[ \t]+,/g, ",")
    .replace(/,(\s*,)+/g, ",")
    .replace(/([:.])\s*,\s*/g, "$1 ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+\./g, ".")
    .trim()
    .replace(/(^|\. )([a-z])/g, (_m, a: string, c: string) => `${a}${c.toUpperCase()}`);
}

/** The real-time pace line every fast-action video prompt gets. */
export const REAL_TIME_PACE = "Real-time pace: the action happens at full real-world speed, sharp and committed, never slowed down";

/** The impact line, only for a real hit (spec.contact or named hit words). Pure. */
export function impactLine(spec: WordingSpec): string | undefined {
  const c = contactOf(spec);
  if (!c) return undefined;
  return `Impact: ${c.what.trim().replace(/[.\s]+$/, "")}, a hard moment of contact, the body jolts and recoils on the hit, the follow-through carries on`;
}

/** The keyframe line of an attack / impact shot in the action style (the hidden-camera acting rule is relaxed there). */
export function actionPoseLine(spec: WordingSpec): string | undefined {
  if (spec.style !== "action" || (spec.beat !== "attack" && spec.beat !== "impact")) return undefined;
  return spec.beat === "attack"
    ? "A frame from a real fight: the body committed to the move, weight shifted, muscles tense, the striking limb drawn back"
    : "A frame from a real fight at the instant before contact: the strike arriving, both bodies braced, weight and tension visible";
}
