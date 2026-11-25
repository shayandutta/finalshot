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
type BPlan = { characters?: { id: string; name: string }[]; subjects?: { id: string; name: string }[]; locations?: { id: string; name: string }[]; blocking?: Blocking[]; shots: BShot[] };

/** The blocking map a shot keeps: its place's map for its script scene, else the place's map without a scene. Pure. */
export function blockingFor(list: Pick<BPlan, "blocking">, shot: Pick<BShot, "locationId" | "scene">): Blocking | undefined {
  if (!shot.locationId || !list.blocking?.length) return undefined;
  const here = list.blocking.filter((b) => b.locationId === shot.locationId);
  return here.find((b) => b.scene !== undefined && b.scene === shot.scene) ?? here.find((b) => b.scene === undefined) ?? (here.length === 1 ? here[0] : undefined);
}

const WIDE = ["extreme_wide", "wide", "medium_wide"];
/** The words of a prop / sign a shot must name to be its insert (4+ letters: "the boxed HUSBAND" -> boxed, husband). */
const keyWords = (t: string) => t.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [];

/**
 * Blocking + coverage checks (the planner's repair loop; only when the plan has blocking maps or coverage roles):
 * - a map names real places and real people / subjects; its eye lines start from someone it places;
 * - every person in a shot of a blocked scene has a position in the map (the scene's cast stands where the map says);
 * - reaction and insert shots belong to a scene: a blocked place, next to another shot of that place;
 * - an insert shows one of the scene's props or signs (it names it);
 * - a scene with coverage: a master (wide / medium-wide) that shows everyone the map places, and at least 3 roles.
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
        const text = `${s.firstFrame} ${s.action}`.toLowerCase();
        if (things.length && !things.some((t) => keyWords(t).some((w) => text.includes(w)))) errors.push(`insert shot ${s.id} shows none of the scene's props or signs (${things.map((t) => `"${t}"`).join(", ")}); an insert is a close detail of one of them: name it in the firstFrame`);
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
  }
  return errors;
}

/**
 * The keyframe lines that restate the blocking for one shot: where the people and subjects in this shot stand and face,
 * their eye lines, the set's props in their places and its signs with their exact words. Pure; [] when unblocked.
 */
export function blockingLines(list: Pick<BPlan, "blocking" | "characters" | "subjects">, shot: Pick<BShot, "locationId" | "scene" | "characterIds" | "subjectIds" | "spec">): string[] {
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
    ...(shot.spec?.coverage === "insert" ? ["An insert: a close detail of one of the set's props or signs, filling the frame"] : []),
    ...(shot.spec?.coverage === "reaction" ? ["A reaction shot: the face reacts to what just happened in the scene"] : []),
  ];
  return lines;
}
