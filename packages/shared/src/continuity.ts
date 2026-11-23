import { z } from "zod";

/**
 * Judge v3 (ROADMAP A2, 2026-11-21): yes/no questions, each with a one-line reason, instead of
 * 0-10 scores (calibration showed the scores were uninformative on both Gemini models: flash
 * gave nearly everything 7, flash-lite everything 10).
 *   green  every applicable check is "yes"
 *   red    a HARD fail: not a photograph (photographic look), frames switch medium, wrong
 *          people count / the same person repeated; the gate adds wrong indoor/outdoor and
 *          duplicates of another shot
 *   amber  any other "no" (camera size, action, setting, identity, outfit, anatomy)
 */
export const MEDIUMS = ["photograph", "3d_render", "anime", "cartoon", "illustration", "painting"] as const;
export type Medium = (typeof MEDIUMS)[number];

/** The yes/no checks, in the order the judge answers them. */
export const CHECKS = ["photograph", "peopleCount", "cameraSize", "pose", "action", "setting", "identity", "outfit", "anatomy"] as const;
export type CheckName = (typeof CHECKS)[number];
export type Answer = "yes" | "no" | "n/a";
/** Asked only when the plan gives what to compare against (n/a otherwise); a "no" means regenerate. */
export const EXTRA_CHECKS = ["framing", "emotion", "surface", "gaze", "props", "samePerson", "sameLight", "onePlace", "lens", "backdrop", "placeTruth", "lightTruth", "startState", "equipment", "handHold", "wardrobeState", "surreal", "anchorLock"] as const;
/** Shayan 2026-11-23: soft on the first try (regenerate), hard after a retry (never picked). Prop colour works the same way. */
export const SOFT_THEN_HARD: readonly ExtraCheckName[] = ["handHold", "wardrobeState", "surreal", "anchorLock"];

/** Does the shot itself ask for a look into the camera? Otherwise nobody looks into the lens (A3 notes, 2026-11-21). */
export function asksForCameraLook(text: string): boolean {
  return /\b(look|looks|looking|stare|stares|staring|gaze|gazes|gazing|glance|glances|glancing|smiles?)\s+(straight\s+|directly\s+|right\s+)?(at|into|to(wards)?)\s+(the\s+)?(camera|lens|viewer|audience)\b|\bto camera\b|\bbreaks? the fourth wall\b|\beye contact with the (camera|viewer)\b/i.test(text);
}
export type ExtraCheckName = (typeof EXTRA_CHECKS)[number];
export type Checks = Record<CheckName, { answer: Answer; reason: string }> & Partial<Record<ExtraCheckName, { answer: Answer; reason: string }>>;

/** Kept for older views (canvas badges, reports): derived from the answers (yes = 10, no = 3). */
export const CRITERIA = ["identity", "outfit", "setting", "style", "realism", "anatomy", "artifacts"] as const;
export type Criterion = (typeof CRITERIA)[number];
export type Criteria = Record<Criterion, number>;

const check = z.object({ answer: z.enum(["yes", "no", "n/a"]), reason: z.string().min(1).max(160) });
/**
 * Judge v16 (Desert Sunset, 2026-11-22: a two-headed animal passed as a reference and was copied into the shots).
 * One entry per planned person/animal the judge is asked to count. count = separate copies in the frame; heads,
 * bodies and legs = what the (most deformed) copy shows; expectedLegs = a healthy one of its kind; whole = the
 * whole body is inside the frame and not hidden (only then is a missing head or leg a defect).
 */
export const CreatureCountSchema = z.object({
  item: z.string().min(1).max(120),
  count: z.number().int().min(0).max(20),
  heads: z.number().int().min(0).max(10),
  bodies: z.number().int().min(0).max(10),
  legs: z.number().int().min(0).max(40),
  expectedLegs: z.number().int().min(0).max(40),
  whole: z.boolean(),
  reason: z.string().min(1).max(160),
});
export type CreatureCount = z.infer<typeof CreatureCountSchema>;

/**
 * The body counts that are wrong, as HARD problems ("animal ..." / "person ..."): a copy, a missing planned
 * one, more than one head or body, or a leg count other than its kind's (fewer only counts when the whole body
 * is visible: a close-up or a hidden leg is not a defect). Pure.
 */
export function creatureProblems(creatures: CreatureCount[] | undefined, label: "animal" | "person" = "animal"): string[] {
  const out: string[] = [];
  for (const c of creatures ?? []) {
    const what = `${label} ${c.item}`;
    if (c.count === 0) { out.push(`${what} missing: planned once, not in frame (${c.reason})`); continue; }
    if (c.count > 1) out.push(`${what} copied: ${c.count} in frame, 1 planned (${c.reason})`);
    if (c.heads > 1 || (c.heads === 0 && c.whole)) out.push(`${what} anatomy: ${c.heads} heads, 1 expected (${c.reason})`);
    if (c.bodies > 1) out.push(`${what} anatomy: ${c.bodies} bodies, 1 expected (${c.reason})`);
    if (c.legs > c.expectedLegs || (c.legs < c.expectedLegs && c.whole)) out.push(`${what} anatomy: ${c.legs} legs, ${c.expectedLegs} expected (${c.reason})`);
  }
  return out;
}

/**
 * An animal the plan does not have (Desert Sunset s6: an empty landscape showed an animal) is a HARD problem.
 * allowance = one-shot subjects the plan names as text only (they may be animals). Pure.
 */
export function unplannedAnimalProblems(animals: number | undefined, planned: number, allowance = 0): string[] {
  if (animals === undefined) return [];
  if (animals > planned + allowance) return [`animal not planned: ${animals} ${animals === 1 ? "animal" : "animals"} in frame, ${planned} planned`];
  // a planned animal that is not there (only when the counts are per animal seen, as the body count gives them)
  if (animals < planned) return [`animal missing: ${animals} in frame, ${planned} planned`];
  return [];
}

/**
 * Judge v16 body count: one image, no plan (COUNT_SYSTEM). Each animal seen, with its own heads/bodies/legs.
 */
export const BodyCountReplySchema = z.object({
  people: z.number().int().min(0).max(50),
  animals: z.array(z.object({
    kind: z.string().min(1).max(80),
    heads: z.number().int().min(0).max(10),
    bodies: z.number().int().min(0).max(10),
    legs: z.number().int().min(0).max(40),
    expectedLegs: z.number().int().min(0).max(40),
    whole: z.boolean(),
    reason: z.string().min(1).max(200),
  })).max(50),
});
export type BodyCountReply = z.infer<typeof BodyCountReplySchema>;

/** The body count as verdict fields: every animal seen is one creature (count 1) checked for heads/bodies/legs. Pure. */
export function bodyCountFields(r: BodyCountReply): { animals: number; creatures: CreatureCount[] } {
  return { animals: r.animals.length, creatures: r.animals.map((a) => ({ item: a.kind, count: 1, heads: a.heads, bodies: a.bodies, legs: a.legs, expectedLegs: a.expectedLegs, whole: a.whole, reason: a.reason.slice(0, 160) })) };
}

/** Part A4 (Lantern Keeper): where the main subject sits, which way it faces, the size and the camera height. */
export const CompositionSchema = z.object({
  subject: z.enum(["left", "centre", "right", "none"]),
  facing: z.enum(["left", "right", "camera", "away", "none"]),
  size: z.enum(["wide", "medium", "close"]),
  height: z.enum(["low", "eye", "high"]),
});
export type Composition = z.infer<typeof CompositionSchema>;

/** Two consecutive keyframes with the same subject third, facing, size and camera height repeat the framing. Pure. */
export function sameComposition(a?: Composition, b?: Composition): boolean {
  return !!a && !!b && a.subject !== "none" && a.subject === b.subject && a.facing === b.facing && a.size === b.size && a.height === b.height;
}

export const ContinuityReplySchema = z.object({
  medium: z.enum(MEDIUMS),
  mediumConsistent: z.boolean(), // false if any frame is drawn in a different medium/style than the others
  people: z.number().int().min(0).max(20), // human figures in the busiest frame; every visible copy counts
  samePersonRepeated: z.boolean(), // the same person appears more than once in one frame (copied front/side/back layout)
  interior: z.boolean(), // the frames show an indoor space (a room, even with a window to the outside)
  // Part A4: the keyframe's composition, described (pixel similarity missed Lantern's repeated framing)
  composition: CompositionSchema.optional(),
  checks: z.object({
    ...(Object.fromEntries(CHECKS.map((c) => [c, check])) as Record<CheckName, typeof check>),
    // framing: framed differently from the previous shot; emotion: the face shows the planned emotion;
    // surface: the place/surface is what the plan says ("on the water" = water, not a pier)
    ...(Object.fromEntries(EXTRA_CHECKS.map((c) => [c, check.optional()])) as Record<ExtraCheckName, z.ZodOptional<typeof check>>),
  }),
  // one yes/no per named accessory the plan lists (glasses, a red scarf): a miss means regenerate
  accessories: z.array(z.object({ item: z.string().min(1).max(120), answer: z.enum(["yes", "no"]), reason: z.string().min(1).max(160) })).optional(),
  // judge v14: one count per HERO OBJECT the shot plans (a red door): every visible copy counts, like people
  // judge v18 (Part 2 item 5): each hero object's colour as planned ("yes" / "no"; "n/a" when none is in frame)
  objects: z.array(z.object({ item: z.string().min(1).max(120), count: z.number().int().min(0).max(20), colour: z.enum(["yes", "no", "n/a"]).optional(), reason: z.string().min(1).max(160) })).optional(),
  // judge v18 (Part 2 item 3): the main subject's height as a % of the frame's height (asked when the plan wants it small)
  subjectHeightPct: z.number().int().min(0).max(100).optional(),
  // judge v16 (Desert Sunset): every animal in the busiest shot frame, every copy counts (compared with the plan)
  animals: z.number().int().min(0).max(50).optional(),
  // judge v16: one body count per planned person/animal to count: copies, heads, bodies, legs
  creatures: z.array(CreatureCountSchema).optional(),
  // judge v24 (B3 identity lock): each main person vs their character sheet (face, hair, age, build, wardrobe)
  identityDrift: z.array(z.object({ item: z.string().min(1).max(120), drift: z.enum(["none", "slight", "different"]), reason: z.string().min(1).max(160) })).optional(),
  reason: z.string().min(1).max(200),
});
export type ContinuityReply = z.infer<typeof ContinuityReplySchema>;

export const MAX_REASON_WORDS = 15;

/** Extra rule for the repair loop: the overall reason must be short (<= 15 words). */
export function checkContinuityReply(reply: ContinuityReply): string[] {
  const words = reply.reason.trim().split(/\s+/).length;
  return words > MAX_REASON_WORDS ? [`reason has ${words} words; use at most ${MAX_REASON_WORDS}`] : [];
}

export type ContinuityScore = "green" | "amber" | "red";

/**
 * Hero props (judge v14, Phase 3 review 2026-11-22: anywhere-door sh2/sh4 showed TWO red doors). The shot's
 * recurring subjects of these kinds are counted like people; each is planned exactly once. Animals are
 * left out (a herd or a dog's double is a different question).
 */
export const PROP_KINDS = ["object", "product", "vehicle"] as const;
export const isPropKind = (kind?: string | null) => !!kind && (PROP_KINDS as readonly string[]).includes(kind);
export type ObjectCount = { item: string; count: number; colour?: "yes" | "no" | "n/a"; reason: string };

/**
 * The planned count of every hero object is 1: a copy (2+) is a hard fail, none in frame a soft one. Part 2 item 5:
 * a hero prop in the wrong colour is a soft problem ("prop colour"); the gate makes it hard after the first try.
 */
export function objectCountProblems(objects: ObjectCount[] | undefined): { hard: string[]; soft: string[] } {
  const hard: string[] = [], soft: string[] = [];
  for (const o of objects ?? []) {
    if (o.count > 1) hard.push(`${o.count} × ${o.item} in frame, 1 planned (${o.reason})`);
    else if (o.count === 0) soft.push(`prop missing: ${o.item} (${o.reason})`);
    if (o.count > 0 && o.colour === "no") soft.push(`prop colour doesn't match the plan: ${o.item} (${o.reason})`);
  }
  return { hard, soft };
}

/**
 * B3 identity lock (judge v24): each main person compared with their character sheet (front + profile views): face
 * shape, hair, apparent age, build and wardrobe. "different" (a different person) is HARD: the keyframe is redone,
 * the clip retaken (CLIP_RETAKE). "slight" (the same person, drifted: hair length, age, face shape a little off) is
 * SOFT: a keyframe regenerates once, a clip goes amber. Pure.
 */
export type IdentityDrift = { item: string; drift: "none" | "slight" | "different"; reason: string };
export function identityDriftProblems(drift: IdentityDrift[] | undefined): { hard: string[]; soft: string[] } {
  const hard: string[] = [], soft: string[] = [];
  for (const d of drift ?? []) {
    if (d.drift === "different") hard.push(`identity drift: ${d.item} is a different person from the character sheet (${d.reason})`);
    else if (d.drift === "slight") soft.push(`identity doesn't match the plan: ${d.item} drifts from the character sheet (${d.reason})`);
  }
  return { hard, soft };
}

/**
 * B3 identity lock: the main people to compare with their character sheets: one entry per PERSON (front, side and back
 * views of one person share a description and count once), only when a sheet image exists. Animals and props have
 * their own counts. Pure.
 */
export function identityLockFor(sheets: { params: { description?: string; kind?: string }; image?: unknown }[]): string[] {
  const out: string[] = [];
  for (const s of sheets) {
    if (!s.image || !(s.params.kind === undefined || s.params.kind === "person")) continue;
    const who = personLabel(String(s.params.description ?? ""));
    if (who && !out.includes(who)) out.push(who);
  }
  return out;
}
/** "Mira, 30s, short black bob. Outfit: ..." -> "Mira, 30s, short black bob" (first sentence, at most 100 chars). */
export const personLabel = (d: string) => d.split(/(?<=[.;])\s|\bOutfit:/)[0]!.replace(/[.;\s]+$/, "").trim().slice(0, 100);

/**
 * Part 2 item 3: "small in the frame" asked = the subject's height at most maxPct of the frame (20%). Over it is a
 * soft problem on the first try (regenerate) and a hard one after (never picked). Pure.
 */
export function subjectScaleProblem(heightPct: number | undefined, maxPct: number | undefined, attempt = 1): string | undefined {
  if (maxPct === undefined || heightPct === undefined || heightPct <= maxPct) return undefined;
  return attempt <= 1
    ? `subject scale doesn't match the plan: the subject is ${heightPct}% of the frame's height, at most ${maxPct}% planned (small in the frame)`
    : `subject too large: ${heightPct}% of the frame's height, at most ${maxPct}% planned (small in the frame), again after a retry`;
}

export interface ShotVerdict {
  score: ContinuityScore;
  sameFace: number; // = identity (kept for the badge and older views)
  outfitMatches: boolean; // outfit >= 7
  settingConsistent: boolean; // setting >= 7
  reason: string;
  medium: Medium;
  criteria: Criteria; // derived from checks (yes = 10, no = 3), for older views
  checks?: Checks; // judge v3: the yes/no answers with reasons
  accessories?: { item: string; answer: "yes" | "no"; reason: string }[];
  objects?: ObjectCount[]; // judge v14: how many of each planned hero object the frame shows
  composition?: Composition; // Part A4
  subjectHeightPct?: number; // judge v18: the main subject's height in % of the frame (asked when it is planned small)
  animals?: number; // judge v16: every animal in the frame (compared with the plan by the gate)
  creatures?: CreatureCount[]; // judge v16: copies, heads, bodies, legs of each planned person/animal counted
  identityDrift?: IdentityDrift[]; // judge v24 (B3): each main person vs their character sheet
  people: number;
  samePersonRepeated: boolean;
  model?: string; // which model judged (a "-lite" fallback is a weaker judge)
  shotMatch?: boolean; // keyframes: camera size AND action match the planned first frame
  interior?: boolean; // keyframes: the frame shows an indoor space
}

/**
 * Programmatic keyframe check (no LLM): SSIM of the clip's first / last frame vs its keyframe.
 * Calibrated on FastWan clips (2026-11-20): own keyframe first ~0.986, a wrong keyframe 0.65;
 * last frames 0.31-0.55 for clips that visibly drifted. An i2v clip must START on its keyframe.
 */
export const FIRST_FRAME_MIN = 0.85;
export const LAST_FRAME_DRIFT = 0.4;
export function applyKeyframeCheck(v: ShotVerdict, sim: { first: number; last: number }): ShotVerdict {
  const criteria = { ...v.criteria, firstFrame: Math.round(sim.first * 1000) / 1000, lastFrame: Math.round(sim.last * 1000) / 1000 } as ShotVerdict["criteria"];
  if (sim.first < FIRST_FRAME_MIN) {
    return { ...v, criteria, score: "red", reason: `doesn't start from its keyframe (first-frame match ${sim.first.toFixed(2)}) · ${v.reason}`.slice(0, 200) };
  }
  if (sim.last < LAST_FRAME_DRIFT && v.score === "green") {
    return { ...v, criteria, score: "amber", reason: `drifts from its keyframe (end match ${sim.last.toFixed(2)}) · ${v.reason}`.slice(0, 200) };
  }
  return { ...v, criteria };
}

/** flash-lite (the quota fallback) misses outfit changes: its verdicts are labelled weaker. */
export const isWeakerJudge = (model?: string | null) => !!model && /lite/i.test(model);

export interface KeyframeGateOpts {
  photographic?: boolean;
  interior?: boolean;
  crowd?: boolean;
  /** a reference image, not a shot: which kind ("animal" = an animal's character sheet, v16) */
  reference?: "character" | "animal" | "place" | "object";
  /** v16: animals the plan has in this frame (reference sheets) + one-shot text subjects that may be animals */
  animals?: { planned: number; allowance?: number };
  /** v16: what the counted bodies are (problem text): animals in keyframes and animal sheets, a person on a person sheet */
  creatureLabel?: "animal" | "person";
  /** Part 2: the subject is planned small: its height at most this % of the frame */
  subjectMaxPct?: number;
  /** Part 2: which try this keyframe is (1 = first): scale and prop colour are soft on the first try, hard after */
  attempt?: number;
}

/**
 * v16: the body-count part of the gate alone (all HARD): wrong heads/bodies/legs of a counted person or animal,
 * and animals in the frame against the plan. A crowded place (a busy market) may show animals among the bystanders.
 */
export function animalGateProblems(v: Pick<ShotVerdict, "animals" | "creatures">, opts: Pick<KeyframeGateOpts, "animals" | "crowd" | "creatureLabel">): string[] {
  return [
    ...creatureProblems(v.creatures, opts.creatureLabel ?? "animal"),
    ...(opts.animals && !opts.crowd ? unplannedAnimalProblems(v.animals, opts.animals.planned, opts.animals.allowance) : []),
  ];
}

/**
 * Keyframe gate (HOTFIX): a keyframe goes to video only if it is a photograph, shows exactly
 * the people planned for the shot (no copies of one person) and the judge does not call it red.
 * Returns the problems; empty = pass.
 */
export function keyframeGateProblems(v: ShotVerdict, plannedPeople: number, opts: KeyframeGateOpts = {}): string[] {
  // hero objects (v14): the judge counts only the objects the shot plans, so any count it returns is checked
  const problems: string[] = [];
  // hard fails (red)
  if ((opts.photographic ?? true) && v.medium !== "photograph") problems.push(`looks like ${v.medium.replace("_", " ")}, not a photograph`);
  if (v.samePersonRepeated) problems.push(`the same person appears ${v.people > 1 ? `${v.people} times` : "more than once"} (copied the reference layout)`);
  // a crowded place (a busy market): bystanders are expected, so the judge counts only the main people
  else if (opts.crowd ? v.checks?.peopleCount?.answer === "no" : v.people !== plannedPeople) problems.push(opts.crowd ? `main people: ${v.checks?.peopleCount?.reason ?? "wrong count"} (${plannedPeople} planned)` : `${v.people} ${v.people === 1 ? "person" : "people"} in frame, ${plannedPeople} planned`);
  if (opts.interior !== undefined && v.interior !== undefined && v.interior !== opts.interior) problems.push(opts.interior ? "outdoors, but the place is indoors" : "indoors, but the place is outdoors");
  const props = objectCountProblems(v.objects);
  problems.push(...props.hard); // a copied hero object is the same failure as a copied person: hard
  // judge v16 (Desert Sunset): wrong head/leg/body counts of a counted person or animal, and an animal the
  // plan does not have, are hard (a two-headed animal, an animal in a planned empty landscape)
  problems.push(...animalGateProblems(v, opts));
  // B3 identity lock: a different person from the character sheet is hard (redo); a slight drift soft (regenerate)
  const drift = opts.reference ? { hard: [], soft: [] } : identityDriftProblems(v.identityDrift);
  problems.push(...drift.hard);
  // references are not shots (supervisor review 1a/1b, 2026-11-21): a place plate is an EMPTY place
  // (never judged on a shot's size, pose or action: "Arthur is missing" failed paratha's kitchen), and a
  // character sheet is judged on identity, outfit and anatomy only ("studio floor instead of sprinting
  // across water" killed ocean-runner's sheet). v16: an animal reference is judged on anatomy (its "no" was
  // ignored before: the two-headed animal's anatomy "no" passed) and every sheet on a plain backdrop.
  if (opts.reference) {
    const keep: readonly string[] = opts.reference === "character" ? ["identity", "outfit", "anatomy", "backdrop"] : opts.reference === "animal" ? ["anatomy", "backdrop"] : opts.reference === "place" ? ["surface", "onePlace"] : ["backdrop"];
    for (const c of keep) {
      const a = (v.checks as Record<string, { answer: string; reason: string } | undefined> | undefined)?.[c];
      if (a?.answer === "no") problems.push(`${c} doesn't match the plan: ${a.reason}`);
    }
    return problems;
  }
  // the planned shot (R3): camera size, pose/facing, first moment of the action; named accessories
  for (const c of ["cameraSize", "pose", "action"] as const) {
    const a = v.checks?.[c];
    if (a?.answer === "no") problems.push(`${c === "cameraSize" ? "camera size" : c} doesn't match the plan: ${a.reason}`);
  }
  for (const c of EXTRA_CHECKS) {
    const a = v.checks?.[c];
    if (a?.answer !== "no") continue;
    // a held prop with no hand on it, a wardrobe state lost: soft on the first try, hard after the retry said it
    problems.push(SOFT_THEN_HARD.includes(c) && (opts.attempt ?? 1) > 1 ? `${c} still wrong after a retry: ${a.reason}` : `${c} doesn't match the plan: ${a.reason}`);
  }
  for (const a of v.accessories ?? []) if (a.answer === "no") problems.push(`accessory missing: ${a.item}`);
  problems.push(...drift.soft);
  const scale = subjectScaleProblem(v.subjectHeightPct, opts.subjectMaxPct, opts.attempt);
  if (scale) problems.push(scale);
  // a wrong-coloured hero prop: soft on the first try, hard after (the retry said the colour)
  problems.push(...props.soft.map((p) => ((opts.attempt ?? 1) > 1 && p.startsWith("prop colour") ? p.replace("prop colour doesn't match the plan", "wrong prop colour again after a retry") : p)));
  if (v.score === "red" && problems.length === 0) problems.push(v.reason);
  return problems;
}

const LABEL: Record<CheckName, string> = {
  photograph: "medium", peopleCount: "people", cameraSize: "camera size", pose: "pose", action: "action", setting: "setting", identity: "face", outfit: "outfit", anatomy: "anatomy",
};
const HARD: CheckName[] = ["photograph", "peopleCount"];

/** Turn the judge's yes/no reply into green / amber / red. `photographic` = the film's look is photographic (the default). */
export function scoreShot(reply: ContinuityReply, opts: { photographic?: boolean } = {}): ShotVerdict {
  const photographic = opts.photographic ?? true;
  const c = reply.checks as Checks;
  const no = CHECKS.filter((k) => c[k]?.answer === "no");
  const missing = [...(reply.accessories ?? []).filter((a) => a.answer === "no"), ...EXTRA_CHECKS.filter((k) => c[k]?.answer === "no").map((k) => ({ item: k, reason: c[k]!.reason }))];
  const props = objectCountProblems(reply.objects);
  const bodies = creatureProblems(reply.creatures);
  const drift = identityDriftProblems(reply.identityDrift);
  const hard = (photographic && reply.medium !== "photograph") || !reply.mediumConsistent || reply.samePersonRepeated || no.some((k) => HARD.includes(k)) || props.hard.length > 0 || bodies.length > 0 || drift.hard.length > 0;
  const first = no[0];
  const score: ContinuityScore = hard ? "red" : no.length || missing.length || props.soft.length || drift.soft.length ? "amber" : "green";
  const reason = photographic && reply.medium !== "photograph" ? `looks like ${reply.medium.replace("_", " ")}, not a photograph · ${reply.reason}`
    : !reply.mediumConsistent ? `frames switch medium or style · ${reply.reason}`
    : bodies[0] ? bodies[0]
    : drift.hard[0] ? drift.hard[0]
    : props.hard[0] && !first ? props.hard[0]
    : first ? `${LABEL[first]}: ${c[first].reason}` : missing[0] ? `missing ${missing[0].item}: ${missing[0].reason}` : reply.reason;
  const pts = (k: CheckName) => (c[k]?.answer === "no" ? 3 : 10);
  const criteria: Criteria = { identity: drift.hard.length ? 0 : drift.soft.length ? 3 : pts("identity"), outfit: pts("outfit"), setting: pts("setting"), style: reply.mediumConsistent ? 10 : 3, realism: pts("photograph"), anatomy: pts("anatomy"), artifacts: pts("anatomy") };
  const size = c.cameraSize?.answer, act = c.action?.answer;
  return {
    score,
    sameFace: criteria.identity,
    outfitMatches: c.outfit?.answer !== "no",
    settingConsistent: c.setting?.answer !== "no",
    reason: reason.slice(0, 200),
    medium: reply.medium,
    criteria,
    checks: c,
    ...(reply.accessories ? { accessories: reply.accessories } : {}),
    ...(reply.objects ? { objects: reply.objects } : {}),
    ...(reply.composition ? { composition: reply.composition } : {}),
    ...(reply.subjectHeightPct !== undefined ? { subjectHeightPct: reply.subjectHeightPct } : {}),
    ...(reply.animals !== undefined ? { animals: reply.animals } : {}),
    ...(reply.creatures ? { creatures: reply.creatures } : {}),
    ...(reply.identityDrift ? { identityDrift: reply.identityDrift } : {}),
    people: reply.people,
    samePersonRepeated: reply.samePersonRepeated,
    interior: reply.interior,
    ...(size && size !== "n/a" && act && act !== "n/a" ? { shotMatch: size === "yes" && act === "yes" } : {}),
  };
}

/**
 * A2.5 film-level judge: the shot list (beats, actions) + every keyframe in film order, four yes/no
 * questions. Pass = story yes, follows yes, removable NO, payoff yes.
 */
export const FILM_CHECKS = ["story", "follows", "removable", "payoff"] as const;
export type FilmCheckName = (typeof FILM_CHECKS)[number];
export const FilmReplySchema = z.object({
  story: check, // can you tell what happens from start to end?
  follows: check, // does each shot follow the one before?
  removable: check.extend({ shot: z.string().max(40).optional() }), // could a shot be removed without losing anything? yes = fail
  payoff: check, // does the ending pay off the opening?
});
export type FilmReply = z.infer<typeof FilmReplySchema>;
/** The failed film checks, as short problems; [] = the film flows. */
export function filmProblems(r: FilmReply): string[] {
  const out: string[] = [];
  if (r.story.answer === "no") out.push(`story unclear: ${r.story.reason}`);
  if (r.follows.answer === "no") out.push(`a shot doesn't follow the one before: ${r.follows.reason}`);
  if (r.removable.answer === "yes") out.push(`removable shot${r.removable.shot ? ` ${r.removable.shot}` : ""}: ${r.removable.reason}`);
  if (r.payoff.answer === "no") out.push(`no payoff: ${r.payoff.reason}`);
  return out;
}

/**
 * Editor pass §8 (docs/EDITOR_PASS.md): "do the cuts feel continuous?" One question per cut, shown the
 * last frame of shot N and the first frame of shot N+1 AFTER trimming. Four yes/no checks (person,
 * place, light, direction), "n/a" when a check doesn't apply (no person on one side, a deliberate
 * change of place). A cut is continuous when none is "no". Added to the golden ledger as
 * `cuts continuous: k/n`.
 */
export const CUT_CHECKS = ["person", "place", "light", "direction"] as const;
export type CutCheckName = (typeof CUT_CHECKS)[number];
export const CutReplySchema = z.object({
  person: check, // the same person (face, hair, outfit), in a position that follows from the last frame
  place: check, // the same place, or a change the plan calls for
  light: check, // the same time of day, light direction and colour
  direction: check, // screen direction kept (moving / facing the same way across the cut)
  reason: z.string().min(1).max(200),
});
export type CutReply = z.infer<typeof CutReplySchema>;
export interface CutVerdict extends CutReply { from: string; to: string; continuous: boolean; problems: string[]; model?: string }

/** The failed checks of one cut, as short problems; [] = the cut is continuous. */
export function cutProblems(r: CutReply): string[] {
  return CUT_CHECKS.filter((c) => r[c].answer === "no").map((c) => `${c}: ${r[c].reason}`);
}
export function cutVerdict(from: string, to: string, r: CutReply, model?: string): CutVerdict {
  const problems = cutProblems(r);
  return { ...r, from, to, continuous: problems.length === 0, problems, ...(model ? { model } : {}) };
}
/** "cuts continuous: k/n" for the golden ledger. */
export function cutsSummary(verdicts: Pick<CutVerdict, "continuous">[]): { passed: number; total: number; label: string } {
  const passed = verdicts.filter((v) => v.continuous).length;
  return { passed, total: verdicts.length, label: `cuts continuous: ${passed}/${verdicts.length}` };
}
