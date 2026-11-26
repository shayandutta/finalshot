import { z } from "zod";

/**
 * Scene blocking + coverage (docs/ADS_GAP_ANALYSIS.md gaps #2 / #3): the reference ads shoot ONE set from many angles
 * (master, mediums, close-ups, reactions, inserts) and every angle keeps the same positions, eye lines, props and signs.
 * The planner writes a blocking map per scene (a place, or a script scene inside it); every shot of that scene keeps it:
 * checkBlocking checks the plan, and the keyframe prompt restates the map for each shot (blockingLines). Pure;
 * structural types only (shotList.ts and shotSpec.ts import this file).
 */

/** What a shot is in the scene's coverage. */
export const COVERAGE_ROLES = ["master", "medium", "close", "reaction", "insert"] as const;
export type CoverageRole = (typeof COVERAGE_ROLES)[number];

export const BlockingSchema = z.object({
  locationId: z.string().min(1).max(40),
  // a script scene inside the place (two scenes in one shop at different moments get two maps); left out = the place
  scene: z.number().int().min(1).max(20).optional(),
  // where each person / subject stands in the SET (not in the frame: the frame changes with the angle), and which way they face
  positions: z.array(z.object({ id: z.string().min(1).max(40), where: z.string().min(1).max(160), facing: z.string().max(80).optional() })).min(1).max(8),
  eyeLines: z.array(z.object({ from: z.string().min(1).max(40), to: z.string().min(1).max(80) })).max(8).default([]),
  props: z.array(z.object({ name: z.string().min(1).max(80), where: z.string().min(1).max(160) })).max(8).default([]),
  // readable signs in the set (the exact words, where they hang): the same words in every angle
  signage: z.array(z.object({ text: z.string().min(1).max(60), where: z.string().min(1).max(160) })).max(6).default([]),
  // the scene is covered from many angles (master + mediums + close-ups + reactions + inserts)
  coverage: z.boolean().optional(),
});
export type Blocking = z.infer<typeof BlockingSchema>;

type BShot = { id: string; order: number; characterIds: string[]; subjectIds?: string[]; locationId: string | null; scene?: number; firstFrame: string; action: string; spec?: { coverage?: CoverageRole; size?: string; userFields?: string[] } };
type BPlan = { characters?: { id: string; name: string }[]; subjects?: { id: string; name: string; description?: string }[]; locations?: { id: string; name: string }[]; blocking?: Blocking[]; shots: BShot[] };

/** The blocking map a shot keeps: its place's map for its script scene, else the place's map without a scene. Pure. */
export function blockingFor(list: Pick<BPlan, "blocking">, shot: Pick<BShot, "locationId" | "scene">): Blocking | undefined {
  if (!shot.locationId || !list.blocking?.length) return undefined;
  const here = list.blocking.filter((b) => b.locationId === shot.locationId);
  return here.find((b) => b.scene !== undefined && b.scene === shot.scene) ?? here.find((b) => b.scene === undefined) ?? (here.length === 1 ? here[0] : undefined);
}

const WIDE = ["extreme_wide", "wide", "medium_wide"];
/** The words of a prop / sign a shot must name to be its insert (4+ letters: "the boxed HUSBAND" -> boxed, husband). */
const keyWords = (t: string): string[] => t.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [];

/** The scene's prop or sign an insert shows: the first one whose key words its firstFrame / action name. Pure. */
export function insertTarget(b: Pick<Blocking, "props" | "signage">, shot: Pick<BShot, "firstFrame" | "action">): { kind: "prop" | "sign"; name: string; where: string } | undefined {
  const text = `${shot.firstFrame} ${shot.action}`.toLowerCase();
  const hit = (t: string) => keyWords(t).some((w) => text.includes(w));
  const p = b.props.find((x) => hit(x.name));
  if (p) return { kind: "prop", name: p.name, where: p.where };
  const g = b.signage.find((x) => hit(x.text));
  return g ? { kind: "sign", name: g.text, where: g.where } : undefined;
}

/** The plan subject (hero prop) a blocking prop is, by its key words in the subject's name. Pure. */
function subjectOf(list: Pick<BPlan, "subjects">, prop: string): { id: string; name: string } | undefined {
  const words = keyWords(prop);
  return (list.subjects ?? []).find((x) => keyWords(x.name).some((w) => words.includes(w)));
}

/** The shot a reaction answers: the shot right before it (film order), when it is in the same blocked scene. Pure. */
function reactsTo(list: Pick<BPlan, "blocking" | "shots">, shot: Pick<BShot, "id" | "locationId" | "scene">): BShot | undefined {
  const shots = [...(list.shots ?? [])].sort((a, b) => a.order - b.order);
  const i = shots.findIndex((x) => x.id === shot.id);
  const prev = i > 0 ? shots[i - 1] : undefined;
  return prev && blockingFor(list, prev) && blockingFor(list, prev) === blockingFor(list, shot) ? prev : undefined;
}

/**
 * Blocking + coverage checks (the planner's repair loop; only when the plan has blocking maps or coverage roles):
 * - a map names real places and real people / subjects; its eye lines start from someone it places;
 * - every person in a shot of a blocked scene has a position in the map (the scene's cast stands where the map says);
 * - reaction and insert shots belong to a scene: a blocked place, next to another shot of that place;
 * - an insert shows one of the scene's props or signs (it names it); when that prop is a planned subject (a hero prop with
 *   its own reference sheet), the insert carries its subjectId, so the close detail is the SAME object as in the master;
 * - a reaction shows the person reacting (a face), and cuts in right after what it reacts to: the shot before it is a
 *   shot of the same scene, and not one of that same person alone (nobody reacts to themselves);
 * - a scene with coverage: a master (wide / medium-wide) that shows everyone the map places, at least 3 roles, and a
 *   single (medium / close / reaction showing only them) of everyone in an eye line with another person (both sides
 *   of a conversation are covered).
 * A field the user edited on the card is never reported.
 */
export function checkBlocking(list: BPlan): string[] {
  const roles = list.shots.some((s) => s.spec?.coverage);
  if (!list.blocking?.length && !roles) return [];
  const errors: string[] = [];
  const locIds = new Set((list.locations ?? []).map((l) => l.id));
  const cast = new Map([...(list.characters ?? []), ...(list.subjects ?? [])].map((x) => [x.id, x.name]));
  for (const b of list.blocking ?? []) {
    const where = `the blocking of ${b.locationId}${b.scene !== undefined ? ` (scene ${b.scene})` : ""}`;
    if (!locIds.has(b.locationId)) errors.push(`${where} names location "${b.locationId}", which is not in locations`);
    for (const p of b.positions) if (!cast.has(p.id)) errors.push(`${where} places "${p.id}", which is not a character or subject id`);
    for (const e of b.eyeLines) if (!b.positions.some((p) => p.id === e.from)) errors.push(`${where} has an eye line from "${e.from}", who has no position in it; place them first`);
  }
  const shots = [...list.shots].sort((a, b) => a.order - b.order);
  const locked = (s: BShot, f: string) => !!s.spec?.userFields?.includes(f);
  for (const [i, s] of shots.entries()) {
    const b = blockingFor(list, s);
    if (b) {
      const missing = s.characterIds.filter((c) => !b.positions.some((p) => p.id === c));
      if (missing.length) errors.push(`shot ${s.id} shows ${missing.map((c) => cast.get(c) ?? c).join(", ")} in ${s.locationId}, but its blocking map gives ${missing.length > 1 ? "them" : "them a"} no position; add ${missing.length > 1 ? "their positions" : "a position"} to the map (where they stand in the set, which way they face)`);
    }
    const role = s.spec?.coverage;
    if ((role === "reaction" || role === "insert") && !locked(s, "coverage")) {
      // the run of consecutive shots in this place around it holds at least one shot of the scene itself
      let lo = i, hi = i;
      while (lo > 0 && shots[lo - 1]!.locationId === s.locationId) lo--;
      while (hi < shots.length - 1 && shots[hi + 1]!.locationId === s.locationId) hi++;
      const near = shots.slice(lo, hi + 1).some((x) => x.spec?.coverage !== "reaction" && x.spec?.coverage !== "insert");
      if (!b) errors.push(`shot ${s.id} is a ${role} shot, but its place ${s.locationId ?? "(none)"} has no blocking map; a ${role} belongs to a scene: write the scene's "blocking" (positions, eye lines, props, signs)`);
      else if (!near) errors.push(`shot ${s.id} is a ${role} shot cut away from its scene; put it right next to another shot of ${s.locationId} (a ${role} cuts in and out of the scene it belongs to)`);
      if (b && role === "insert") {
        const things = [...b.props.map((p) => p.name), ...b.signage.map((x) => x.text)];
        const target = insertTarget(b, s);
        if (things.length && !target) errors.push(`insert shot ${s.id} shows none of the scene's props or signs (${things.map((t) => `"${t}"`).join(", ")}); an insert is a close detail of one of them: name it in the firstFrame`);
        const subject = target?.kind === "prop" ? subjectOf(list, target.name) : undefined;
        if (subject && !(s.subjectIds ?? []).includes(subject.id) && !locked(s, "subjectIds")) errors.push(`insert shot ${s.id} shows ${target!.name}, which is the subject "${subject.id}" (${subject.name}), but does not list it; put "${subject.id}" in its subjectIds so the close detail is the same object as in the scene's other angles`);
      }
      if (b && role === "reaction") {
        const prev = reactsTo(list, s);
        if (!s.characterIds.length) errors.push(`reaction shot ${s.id} shows nobody; a reaction is a face reacting: put the reacting person's id in its characterIds`);
        else if (near && !prev) errors.push(`reaction shot ${s.id} opens its scene; a reaction cuts in right after what it reacts to: move it after the shot of ${s.locationId} it answers`);
        else if (prev && prev.characterIds.length === 1 && s.characterIds.length === 1 && prev.characterIds[0] === s.characterIds[0] && prev.spec?.coverage !== "insert") errors.push(`reaction shot ${s.id} shows ${cast.get(s.characterIds[0]!) ?? s.characterIds[0]} reacting to their own shot ${prev.id}; a reaction is someone else's face answering what just happened: show another person of the scene, or make ${s.id} a "close"`);
      }
    }
  }
  for (const b of list.blocking ?? []) {
    if (!b.coverage) continue;
    const here = shots.filter((s) => blockingFor(list, s) === b);
    const where = `scene ${b.locationId}${b.scene !== undefined ? ` (scene ${b.scene})` : ""}`;
    const people = b.positions.filter((p) => (list.characters ?? []).some((c) => c.id === p.id)).map((p) => p.id);
    const master = here.find((s) => s.spec?.coverage === "master");
    if (!master) errors.push(`${where} asks for coverage but has no "master" shot: one wide or medium_wide shot of the whole set with everyone in it ("spec.coverage": "master")`);
    else {
      if (master.spec?.size && !WIDE.includes(master.spec.size) && !locked(master, "size")) errors.push(`the master shot ${master.id} of ${where} is "${master.spec.size}"; a master is wide or medium_wide, the whole set in view`);
      const out = people.filter((c) => !master.characterIds.includes(c));
      if (out.length) errors.push(`the master shot ${master.id} of ${where} leaves out ${out.map((c) => cast.get(c) ?? c).join(", ")}; the master shows everyone the blocking places`);
    }
    const distinct = new Set(here.map((s) => s.spec?.coverage).filter(Boolean));
    if (distinct.size < 3) errors.push(`${where} asks for coverage but its shots use ${distinct.size} coverage role${distinct.size === 1 ? "" : "s"}; cover the set from at least 3 (master, medium, close, reaction, insert)`);
    // both sides of a conversation: everyone in an eye line with another person of the map gets a single
    const talking = [...new Set(b.eyeLines.filter((e) => e.from !== e.to && people.includes(e.from) && people.includes(e.to)).flatMap((e) => [e.from, e.to]))];
    const single = (c: string) => here.some((s) => s.characterIds.length === 1 && s.characterIds[0] === c && ["medium", "close", "reaction"].includes(s.spec?.coverage ?? ""));
    const uncovered = talking.filter((c) => !single(c));
    if (uncovered.length) errors.push(`${where} covers a conversation but ${uncovered.map((c) => cast.get(c) ?? c).join(", ")} ${uncovered.length > 1 ? "have" : "has"} no single; give ${uncovered.length > 1 ? "each of them" : "them"} a "medium", "close" or "reaction" shot showing only them (shot / reverse shot)`);
  }
  return errors;
}

/**
 * The keyframe lines that restate the blocking for one shot: where the people and subjects in this shot stand and face,
 * their eye lines, the set's props in their places and its signs with their exact words. Pure; [] when unblocked.
 */
export function blockingLines(list: Pick<BPlan, "blocking" | "characters" | "subjects"> & { shots?: BShot[] }, shot: Pick<BShot, "locationId" | "scene" | "characterIds" | "subjectIds" | "spec"> & Partial<Pick<BShot, "id" | "firstFrame" | "action">>): string[] {
  const b = blockingFor(list, shot);
  if (!b) return [];
  const names = new Map([...(list.characters ?? []), ...(list.subjects ?? [])].map((x) => [x.id, x.name]));
  const inShot = new Set([...shot.characterIds, ...(shot.subjectIds ?? [])]);
  const trim = (t: string) => t.trim().replace(/[.\s]+$/, "");
  const pos = b.positions.filter((p) => inShot.has(p.id)).map((p) => `${names.get(p.id) ?? p.id} ${trim(p.where)}${p.facing ? `, facing ${trim(p.facing).replace(/^facing /i, "")}` : ""}`);
  const eyes = b.eyeLines.filter((e) => inShot.has(e.from)).map((e) => `${names.get(e.from) ?? e.from} looks at ${names.get(e.to) ?? e.to}`);
  const lines = [
    ...(pos.length ? [`Blocking, the same in every angle of this scene: ${pos.join("; ")}`] : []),
    ...(eyes.length ? [`Eye lines: ${eyes.join("; ")}`] : []),
    ...(b.props.length ? [`The set's props, always in the same places: ${b.props.map((p) => `${trim(p.name)} ${trim(p.where)}`).join("; ")}`] : []),
    ...(b.signage.length ? [`The set's signs, with exactly these words wherever they are in view: ${b.signage.map((x) => `"${x.text}" ${trim(x.where)}`).join("; ")}`] : []),
    ...(shot.spec?.coverage === "insert" ? [insertLine(b, shot)] : []),
    ...(shot.spec?.coverage === "reaction" ? [reactionLine(list, shot, names)] : []),
  ];
  return lines;
}

/** Gap #15: the insert names the prop / sign it shows, in its place in the set (else the generic line). Pure. */
function insertLine(b: Blocking, shot: Partial<Pick<BShot, "firstFrame" | "action">>): string {
  const t = shot.firstFrame !== undefined || shot.action !== undefined ? insertTarget(b, { firstFrame: shot.firstFrame ?? "", action: shot.action ?? "" }) : undefined;
  if (!t) return "An insert: a close detail of one of the set's props or signs, filling the frame";
  const trim = (x: string) => x.trim().replace(/[.\s]+$/, "");
  return t.kind === "prop"
    ? `An insert: a close detail of ${trim(t.name)} (${trim(t.where)}), filling the frame, the same object as in every other angle of this scene`
    : `An insert: a close detail of the sign "${t.name}" (${trim(t.where)}), filling the frame, exactly these words`;
}

/** Gap #15: the reaction names what it answers (the shot right before it in the scene), else the generic line. Pure. */
function reactionLine(list: Pick<BPlan, "blocking"> & { shots?: BShot[] }, shot: Pick<BShot, "locationId" | "scene" | "characterIds"> & Partial<Pick<BShot, "id">>, names: Map<string, string>): string {
  const prev = list.shots && shot.id ? reactsTo({ blocking: list.blocking, shots: list.shots }, { id: shot.id, locationId: shot.locationId, scene: shot.scene }) : undefined;
  const face = shot.characterIds.length === 1 ? `${names.get(shot.characterIds[0]!) ?? shot.characterIds[0]}'s face` : "the face";
  if (!prev) return `A reaction shot: ${face} reacts to what just happened in the scene`;
  const what = `${prev.action}`.trim().replace(/[.\s]+$/, "");
  return `A reaction shot: ${face} reacts to what just happened in the scene, outside this frame (${what.charAt(0).toLowerCase()}${what.slice(1)}); only the reaction is in the picture`;
}
