import { z } from "zod";
import type { ShotVerdict } from "./continuity";
import { isBigMove, type CameraPreset } from "./shotSpec";
import { renderRouteFor } from "./workflows/render";

/**
 * Clip check over time (Desert Sunset review item 4, 2026-11-22). A clip's frames at 0/25/50/75/100% go to the judge
 * in their own call, without the plan's names; for each frame it counts the people, lists the animals with the
 * species each looks like there and its head, and answers two questions across the frames: does every body stay the
 * same kind (sameKind) and stay one whole separate body (bodiesIntact). Code then compares the frames with each other
 * and with the plan (the shot's people and animals):
 *   HARD (the clip fails: red): a people or animal count that changes over the clip, an animal whose species changes
 *   between frames, sameKind "no", bodiesIntact "no".
 *   soft (amber): the same wrong count in every frame (it came with the keyframe: the keyframe gate's job).
 */
export const CLIP_SUBJECT_KINDS = ["person", "animal"] as const;
export type ClipSubjectKind = (typeof CLIP_SUBJECT_KINDS)[number];
export interface ClipSubject { name: string; kind: ClipSubjectKind; count: number }
/**
 * A2 (batch 2): background = the place's everyday life moves through the clip (people walk past, birds take off):
 * people (or animals) in the background come and go, so their per-frame count is not a body defect.
 */
export interface ClipPlan { subjects: ClipSubject[]; frames: number; background?: { people?: boolean; animals?: boolean }; surreal?: number }

const answer = z.object({ answer: z.enum(["yes", "no"]), reason: z.string().min(1).max(200) });
export const ClipReplySchema = z.object({
  frames: z.array(z.object({
    people: z.number().int().min(0).max(30),
    animals: z.array(z.object({
      looksLike: z.string().min(1).max(60), // the species this body looks like in this frame
      head: z.string().min(1).max(160), // the head as seen here: colour, shape, ears, muzzle, markings, or "not visible"
      body: z.string().min(1).max(160), // the coat colour of the body as seen here
      headMatchesBody: z.enum(["yes", "no", "not visible"]), // the head belongs to this body (same colour and species)
    })).max(30),
    note: z.string().max(200).default(""),
  })),
  sameKind: answer,
  bodiesIntact: answer,
});
export type ClipReply = z.infer<typeof ClipReplySchema>;
/** Harness 1129 (VIDEO_JUDGE=1): one timestamped fault from the native-video clip judge (video-judge-v1). */
export interface VideoFault { type: string; start: number; end: number; severity: "hard" | "soft"; what: string; fix: string }
/** `faults` / `source` only on a clip judged as a whole video (VIDEO_JUDGE=1); frame-judged clips never carry them. */
export interface ClipResult extends ClipReply { hard: string[]; soft: string[]; model?: string; faults?: VideoFault[]; source?: "video" }

/** Repair-loop rule: one description per frame. */
export function checkClipReply(reply: ClipReply, frames: number): string[] {
  return reply.frames.length === frames ? [] : [`"frames" has ${reply.frames.length} entries; give exactly ${frames}, one per image, in order`];
}

/** "Dromedary camel" and "camel" are one species; "camel" and "horse" are not. */
export function sameSpecies(a: string, b: string): boolean {
  const words = (s: string) => s.toLowerCase().replace(/[^a-z ]+/g, " ").split(/\s+/).filter((w) => w.length > 2).map((w) => w.replace(/(es|s)$/, ""));
  const wa = words(a), wb = words(b);
  if (!wa.length || !wb.length) return true; // nothing to compare
  return wa.some((w) => wb.includes(w));
}

/**
 * Coat colour families for "does this head belong to this body". Light and shadow words (dark, light, pale,
 * shadowed, silhouette) are not colours here: sunset light darkens one part and not the other. Two descriptions
 * clash only when both name a colour and no family is shared.
 */
const COLOUR_FAMILIES: Record<string, string[]> = {
  warm: ["brown", "tan", "beige", "sand", "sandy", "golden", "gold", "fawn", "khaki", "caramel", "chestnut", "rust", "orange", "ochre", "tawny", "bronze", "copper", "honey", "buff", "yellow", "cream", "ivory", "bay", "red", "reddish", "brownish", "tannish"],
  white: ["white", "whitish", "snow", "snowy"],
  black: ["black", "blackish", "jet"],
  grey: ["grey", "gray", "greyish", "grayish", "silver", "silvery"],
};
export function colourFamilies(text: string): Set<string> {
  const words = text.toLowerCase().split(/[^a-z]+/);
  const out = new Set<string>();
  for (const [family, names] of Object.entries(COLOUR_FAMILIES)) if (words.some((w) => names.includes(w))) out.add(family);
  return out;
}
/** A head described in another colour than its body ("white head" on a "tan" body); unknown or unseen = no clash. */
export function headClashes(head: string, body: string): boolean {
  if (/not visible|unseen|hidden/i.test(head)) return false;
  const h = colourFamilies(head), b = colourFamilies(body);
  return h.size > 0 && b.size > 0 && ![...h].some((f) => b.has(f));
}

/** Pure: the clip's hard and soft problems from the judge's per-frame answers and the plan. */
export function clipProblems(reply: ClipReply, plan: ClipPlan): { hard: string[]; soft: string[] } {
  const hard: string[] = [], soft: string[] = [];
  const planned = { person: 0, animal: 0 };
  for (const s of plan.subjects) planned[s.kind] += s.count;
  const series = { person: reply.frames.map((f) => f.people), animal: reply.frames.map((f) => f.animals.length) };
  for (const kind of ["person", "animal"] as const) {
    const counts = series[kind];
    if (!counts.length) continue;
    // A2: passers-by (or birds) of a place with life come and go; the keyframe gate counted the main people
    if (kind === "person" ? plan.background?.people : plan.background?.animals) continue;
    const max = Math.max(...counts), min = Math.min(...counts);
    const what = kind === "person" ? "people" : "animals";
    if (min !== max) hard.push(`${what} per frame ${counts.join(",")}: a body appears, vanishes, splits or merges mid-clip (${planned[kind]} planned)`);
    // the same wrong count in EVERY frame came with the keyframe (its gate's job): a retake from it would not fix it
    // E: a declared surreal element may be a creature (a whale in the sky): it is planned, not an extra animal
    else if (max > planned[kind] + (kind === "animal" ? plan.surreal ?? 0 : 0)) soft.push(`${max} ${what} in every frame, ${planned[kind]} planned`);
    else if (max < planned[kind]) soft.push(`${max} ${what} in the clip, ${planned[kind]} planned`);
  }
  // species per frame vs the first frame, animal by animal (same count only: a count change is reported above)
  const first = reply.frames[0]?.animals ?? [];
  reply.frames.forEach((f, k) => {
    if (k === 0 || f.animals.length !== first.length) return;
    const changed = f.animals.find((a, i) => !sameSpecies(a.looksLike, first[i]!.looksLike) && !first.some((b) => sameSpecies(a.looksLike, b.looksLike)));
    if (changed && !hard.some((h) => h.startsWith("an animal changes species"))) hard.push(`an animal changes species in frame ${k + 1}: ${first.map((a) => a.looksLike).join(", ")} -> ${f.animals.map((a) => a.looksLike).join(", ")} (head: ${changed.head})`);
  });
  // a head that does not belong to its body (a head of another animal growing out of it)
  const headProblem = (k: number, what: string, a: { head: string; body: string }) => {
    if (!hard.some((h) => h.startsWith("an animal's head"))) hard.push(`an animal's head ${what} in frame ${k + 1}: head ${a.head}; body ${a.body}`);
  };
  const seenHead = new Map<number, Set<string>>(); // per animal (by position): the colours of its head so far
  reply.frames.forEach((f, k) => f.animals.forEach((a, i) => {
    if (a.headMatchesBody === "no" || headClashes(a.head, a.body)) return headProblem(k, "does not match its body", a);
    if (a.headMatchesBody === "not visible" || /not visible|unseen|hidden/i.test(a.head)) return;
    const h = colourFamilies(a.head), body = colourFamilies(a.body);
    if (!h.size) return;
    const before = seenHead.get(i);
    seenHead.set(i, new Set([...(before ?? []), ...h]));
    // after frame 1, a head (first seen now, or seen before) in a colour neither its body nor its earlier head had
    // (Desert Sunset sh7: a white head grew out of a brown animal in the last frame)
    const fresh = [...h].filter((c) => !body.has(c) && !before?.has(c));
    if (k > 0 && body.size && fresh.length) headProblem(k, before ? "changes colour" : "appears", a);
  }));
  if (reply.sameKind.answer === "no") hard.push(`a body changes kind mid-clip: ${reply.sameKind.reason}`);
  if (reply.bodiesIntact.answer === "no") hard.push(`bodies merge or split: ${reply.bodiesIntact.reason}`);
  return { hard, soft };
}

/** The clip check folded into the shot verdict: a hard problem makes it red, a soft one amber. */
export function applyClipCheck<V extends ShotVerdict>(v: V, reply: ClipReply, plan: ClipPlan, model?: string): V & { clip: ClipResult } {
  const { hard, soft } = clipProblems(reply, plan);
  const clip: ClipResult = { ...reply, hard, soft, ...(model ? { model } : {}) };
  if (hard.length) return { ...v, clip, score: "red", reason: `clip: ${hard[0]}`.slice(0, 200) };
  if (soft.length && v.score === "green") return { ...v, clip, score: "amber", reason: `clip: ${soft[0]}`.slice(0, 200) };
  return { ...v, clip };
}

/** The name of a reference from its description ("Rider: A solitary traveler ..." -> "Rider"). */
export function subjectName(description: string, fallback: string): string {
  const m = /^\s*([^:.\n]{1,60}):/.exec(description);
  return m ? m[1]!.trim() : fallback;
}

/**
 * The planned people and animals of a clip, from its keyframe's references (one body each) and its planned people
 * count (people without a reference, text only, are added as one row). Objects, products and vehicles are left to
 * the keyframe judge.
 */
export function clipPlanFor(sheets: { description?: string; kind?: string }[], plannedPeople: number | undefined, frames: number, background?: ClipPlan["background"]): ClipPlan {
  const subjects: ClipSubject[] = [];
  sheets.forEach((s, i) => {
    const kind = s.kind ?? "person";
    if (kind !== "person" && kind !== "animal") return;
    subjects.push({ name: subjectName(s.description ?? "", `${kind} ${i + 1}`), kind, count: 1 });
  });
  const people = subjects.filter((s) => s.kind === "person").length;
  if (typeof plannedPeople === "number" && plannedPeople > people) subjects.push({ name: "other planned people", kind: "person", count: plannedPeople - people });
  return { subjects, frames, ...(background?.people || background?.animals ? { background } : {}) };
}

/**
 * CLIP_RETAKE=1 (off by default): a clip that fails its check is made again ONCE (another seed, same generation
 * path and spend accounting); a second failure keeps the better take, flagged. Agreed rule, STATUS §8 PHASE 4.
 */
export function clipRetakeOn(env: Record<string, string | undefined>): boolean {
  return env.CLIP_RETAKE === "1";
}

/**
 * B4 best-of-2 takes: BEST_OF=2 (default off = 1 take). Two clip takes with different seeds on the shot's own route
 * (Veo or Wan); the clip judge checks both and the better one is kept, the other stays a selectable take.
 */
export function bestOfTakes(env: Record<string, string | undefined>): 1 | 2 {
  return (env.BEST_OF ?? "").trim() === "2" ? 2 : 1;
}
/**
 * Only the film's hero shot, the big-move shots (crash zoom, dolly zoom, FPV, bullet time) and the whip pans get two
 * takes (research item 8: whip_pan was excluded although this comment named it; it is not a "big" move for restraint).
 */
export function bestOfApplies(spec: { hero?: boolean; move?: CameraPreset; move2?: CameraPreset } | undefined): boolean {
  return !!spec && (!!spec.hero || isBigMove(spec.move) || isBigMove(spec.move2) || spec.move === "whip_pan" || spec.move2 === "whip_pan");
}
/**
 * The shot videos that get a second take: the route's takes (BEST_OF set = it wins; else the shot's workflow preset,
 * WORKFLOWS_PLAN Phase 2) = 2, and the shot is the hero or a big move. Pure.
 */
export function bestOfShot(env: Record<string, string | undefined>, spec: (Parameters<typeof bestOfApplies>[0] & { style?: string; look?: string }) | undefined): boolean {
  return renderRouteFor(spec, env).bestOf === 2 && bestOfApplies(spec);
}

/** Which judge model produced a verdict, as a report says it: gemini-3.5-flash / gemini-3.5-flash-lite / claude. */
export function judgedBy(model?: string | null): string {
  if (!model) return "unknown";
  if (/^claude/i.test(model)) return "claude";
  return model;
}
