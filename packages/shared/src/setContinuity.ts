import { z } from "zod";
import { blockingFor, type Blocking } from "./blocking";
import { labelMatch } from "./productCheck";

/**
 * Gap #8 (docs/GAPS_1126_PLAN.md, ADS_GAP_ANALYSIS #2/#3): set continuity across the shots of ONE place. A keyframe is
 * compared with the earlier approved keyframes of the same place (same location id and the same blocking scene) for
 * what must stay the same: the scene's planned props and signs (hard), its set dressing / furniture, the light
 * direction and time of day, and each person's wardrobe state (soft drift). Planned changes are never checked: a prop
 * an earlier shot's end state or this shot's object states mention, a planned light change or another time of day, a
 * wardrobe state the plan changes, a different set dressing line.
 * The judge (setcontinuity-v1, packages/llm/src/prompts/setContinuity.ts) is blind: it describes and compares what it
 * sees, it is never told the sign words or what the plan expects; code decides here. Pure.
 */

export type SetItemKind = "prop" | "sign" | "dressing" | "light" | "wardrobe";
export type SetItem = {
  id: string; // P1, S1, D, L, W1 ...
  kind: SetItemKind;
  /** what the judge is asked to find (no sign words: the judge reads them blind) */
  label: string;
  /** signs: the planned words (code only) */
  words?: string;
  /** a missing / changed prop or sign is hard; dressing, light and wardrobe drift are soft */
  hard: boolean;
};

/** One shot as the check needs it: its plan id, place and scene, and the fields of its resolved spec that matter. */
export interface SetShot {
  shotId: string;
  locationId: string | null;
  scene?: number;
  interior?: boolean;
  time?: string;
  light?: string;
  lightChange?: string;
  setDressing?: string;
  wardrobe?: { characterId: string; name: string; state?: string }[];
  /** hero objects whose state this shot plans (the start differs from the reference) */
  objectStates?: { name: string; start: string }[];
  /** what this shot leaves changed: its end state / later action / end action */
  changes?: string[];
  /** gap #17: the impossible elements this shot plans ("the boxed HUSBAND: sprouts wings and flies off"): planned changes */
  surreal?: string[];
}

export const SET_PROBLEM_HARD = "set continuity broken: ";
/** The soft prefix (keyframeGate isSoftProblem knows it: a redraw, may still be picked as the last resort). */
export const SET_PROBLEM_SOFT = "set continuity drift: ";
/** Earlier keyframes sent to the judge at most: the nearest and the first one of the place (the master). */
export const SET_MAX_EARLIER = 2;
/** Estimate: judge calls per checked keyframe (gate redraws). NOT MEASURED: a planning constant, as REALISM_TRIES. */
export const SET_CONTINUITY_TRIES = 1.5;

/** Gap #17: a planned impossible element that lights the room (glows, burns, an eclipse) changes the light on purpose. */
const SURREAL_LIGHT = /\b(?:glow(?:s|ing)?|light(?:s|ing)?|lit|shin(?:e|es|ing)|blaz(?:e|es|ing)|burn(?:s|ing)?|fire|flames?|lightning|sun|moon|eclipse|darkness|dark|neon|sparks?|luminous|radiant)\b/i;
const keyWords = (t: string) => t.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [];
const trim = (t: string) => t.trim().replace(/[.\s]+$/, "");
const norm = (t?: string) => (t ?? "").toLowerCase().replace(/\s+/g, " ").trim();

/** Pure: two shots are in the same set for this check: the same place and the same blocking map (scene). */
export function sameSet(plan: { blocking?: Blocking[] }, a: Pick<SetShot, "locationId" | "scene">, b: Pick<SetShot, "locationId" | "scene">): boolean {
  if (!a.locationId || a.locationId !== b.locationId) return false;
  const ba = blockingFor(plan, a), bb = blockingFor(plan, b);
  if (ba || bb) return ba === bb;
  return (a.scene ?? null) === (b.scene ?? null); // no maps: two script scenes in one place are two moments
}

/**
 * Pure: what to check on `now` against the earlier shots of its set (nearest first). [] = nothing to check.
 * `blocking` is the scene's map (props and signs); without one only dressing, light and wardrobe are checked.
 */
export function setContinuityItems(now: SetShot, earlier: readonly SetShot[], blocking?: Blocking): SetItem[] {
  if (!earlier.length) return [];
  const nearest = earlier[0]!;
  // planned changes between the earlier shots and this one: their end states, and this shot's object states
  // gap #17: a planned impossible element is a planned change too (a prop that sprouts wings is not a broken prop)
  const changed = [...earlier.flatMap((s) => s.changes ?? []), ...(now.objectStates ?? []).map((o) => `${o.name} ${o.start}`), ...(now.surreal ?? [])].join(" ").toLowerCase();
  const plannedChange = (name: string) => keyWords(name).some((w) => changed.includes(w));
  const items: SetItem[] = [];
  for (const [i, p] of (blocking?.props ?? []).entries()) {
    if (plannedChange(p.name)) continue;
    items.push({ id: `P${i + 1}`, kind: "prop", label: `${trim(p.name)} (${trim(p.where)})`, hard: true });
  }
  for (const [i, s] of (blocking?.signage ?? []).entries()) {
    if (plannedChange(s.text) || plannedChange(s.where)) continue;
    items.push({ id: `S${i + 1}`, kind: "sign", label: `the sign or writing ${trim(s.where)}`, words: s.text, hard: true });
  }
  // gap #17: impossible elements the earlier shot did not have change the room on purpose (dressing, and light when they glow)
  const newSurreal = (now.surreal ?? []).filter((x) => !(nearest.surreal ?? []).some((y) => norm(y) === norm(x)));
  // set dressing: only when both shots plan the same dressing (a different line is a planned change)
  if (now.setDressing && norm(now.setDressing) === norm(nearest.setDressing) && !newSurreal.length) {
    items.push({ id: "D", kind: "dressing", label: "the set dressing: furniture, lamps and the objects on the surfaces, and where they stand", hard: false });
  }
  // light: unless this shot plans a light change or another time of day
  const timeChanges = !!now.time && !!nearest.time && norm(now.time) !== norm(nearest.time);
  const surrealLight = newSurreal.some((x) => SURREAL_LIGHT.test(x));
  if (!now.lightChange && !timeChanges && !surrealLight) items.push({ id: "L", kind: "light", label: "the light: which side the main light comes from, its colour, and the time of day", hard: false });
  // wardrobe: each person in both shots whose planned state is the same
  for (const [i, w] of (now.wardrobe ?? []).entries()) {
    const before = nearest.wardrobe?.find((x) => x.characterId === w.characterId);
    if (!before || norm(before.state) !== norm(w.state)) continue;
    items.push({ id: `W${i + 1}`, kind: "wardrobe", label: `${w.name}'s clothes as worn (hood, glasses, sleeves, coat, accessories)`, hard: false });
  }
  return items;
}

const yn = z.enum(["yes", "no", "unclear"]);
export const SetContinuityReplySchema = z.object({
  images: z.array(z.object({ note: z.string() })).min(2),
  items: z.array(z.object({
    id: z.string(),
    earlierVisible: z.array(yn).min(1), // one per earlier image
    nowVisible: yn,
    spotInView: yn, // in the new image, is the spot where it was in the earlier image(s) in view?
    wordsEarlier: z.string().optional(), // signs: the words read in the earlier image(s)
    wordsNow: z.string().optional(), // signs: the words read in the new image
    same: yn,
    differs: z.string(),
  })),
});
export type SetContinuityReply = z.infer<typeof SetContinuityReplySchema>;

/** Pure: the reply answers every item, with one visibility per earlier image (repair messages otherwise). */
export function checkSetContinuityReply(reply: SetContinuityReply, items: readonly SetItem[], earlier: number): string[] {
  const out: string[] = [];
  if (reply.images.length !== earlier + 1) out.push(`"images" needs exactly ${earlier + 1} entries, one per image`);
  for (const it of items) {
    const r = reply.items.find((x) => x.id === it.id);
    if (!r) out.push(`"items" is missing "${it.id}": answer every item`);
    else if (r.earlierVisible.length !== earlier) out.push(`item "${it.id}": "earlierVisible" needs exactly ${earlier} entries, one per earlier image`);
  }
  return out;
}

/** Pure: the gate problems from a reply. Hard: a planned prop / sign gone from its spot, changed, or a sign with other words. Soft: drift. */
export function setContinuityProblems(items: readonly SetItem[], reply: SetContinuityReply): { hard: string[]; soft: string[] } {
  const hard: string[] = [], soft: string[] = [];
  for (const it of items) {
    const r = reply.items.find((x) => x.id === it.id);
    if (!r) continue;
    const seenBefore = r.earlierVisible.includes("yes");
    const why = r.differs.trim() ? `: ${trim(r.differs).slice(0, 160)}` : "";
    if (it.kind === "prop" || it.kind === "sign") {
      if (!seenBefore) continue; // nothing to compare with
      if (r.nowVisible === "no" && r.spotInView === "yes") { hard.push(`${SET_PROBLEM_HARD}${it.label} is gone; it is there in the earlier shot of this place`); continue; }
      if (r.nowVisible !== "yes") continue;
      if (it.kind === "sign" && it.words && r.wordsNow?.trim()) {
        const m = labelMatch(it.words, r.wordsNow);
        if (m.status === "misspelled") { hard.push(`${SET_PROBLEM_HARD}${it.label} reads "${trim(r.wordsNow).slice(0, 80)}", the scene's sign says "${it.words}"`); continue; }
        if (m.status === "exact") continue; // the planned words, letter for letter: the sign is the same
      }
      if (r.same === "no") hard.push(`${SET_PROBLEM_HARD}${it.label} changed from the earlier shot${why}`);
      continue;
    }
    if (r.same !== "no") continue;
    if (it.kind === "wardrobe" && (r.nowVisible !== "yes" || !seenBefore)) continue;
    soft.push(`${SET_PROBLEM_SOFT}${it.label} differs from the earlier shot${why}`);
  }
  return { hard, soft };
}

/**
 * Pure (Leftovers L1): the redraw line after a failed set-continuity check, naming only what failed (the same decision
 * as setContinuityProblems, item by item): a missing / changed prop, a sign with its planned words, dressing, light,
 * wardrobe. "" when nothing failed (or no reply).
 */
export function setContinuityRetryLine(r: { items: readonly SetItem[]; reply?: SetContinuityReply } | undefined): string {
  if (!r?.reply) return "";
  const parts: string[] = [];
  for (const it of r.items) {
    const p = setContinuityProblems([it], r.reply);
    if (!p.hard.length && !p.soft.length) continue;
    if (it.kind === "prop") parts.push(`${trim(it.label)} exactly as in the earlier shot, in the same spot`);
    else if (it.kind === "sign") parts.push(it.words ? `${trim(it.label)} reading exactly "${it.words}", the same sign as before` : `${trim(it.label)} unchanged`);
    else if (it.kind === "dressing") parts.push("the same set dressing (furniture, lamps, objects on the surfaces) in the same places");
    else if (it.kind === "light") parts.push("the same light as the earlier shot (the main light from the same side, the same colour and time of day)");
    else parts.push(`${trim(it.label.replace(/ \(.*\)$/, ""))} the same as in the earlier shot`);
  }
  return parts.length ? ` Same set as the earlier shots of this place: ${parts.join("; ")}.` : "";
}

type EstShot = { id: string; order: number; locationId: string | null; scene?: number };
/**
 * Pure: the set-continuity judge calls a plan's keyframes make: one per keyframe try of every shot that has an earlier
 * shot in the same set, x SET_CONTINUITY_TRIES. (A shot whose items all drop out as planned changes makes no call: this
 * slightly over-counts, which is the safe side for an estimate.)
 */
export function setContinuityJudgeCalls(plan: { blocking?: Blocking[]; shots: EstShot[] }): number {
  const shots = [...plan.shots].sort((a, b) => a.order - b.order);
  const checked = shots.filter((s, i) => shots.slice(0, i).some((e) => sameSet(plan, e, s))).length;
  return checked * SET_CONTINUITY_TRIES;
}
