import { z } from "zod";
import { blockingFor } from "./blocking";
import type { ShotList } from "./shotList";
import { resolveSpec } from "./shotSpec";

/**
 * Gap #15 (docs/GAPS_1126_PLAN.md): the image check of the 180-degree line. checkSceneAxis (shotSpec.ts) keeps the PLAN
 * on one side of the line (each person one screen side per blocked scene, eye lines meeting across the cut); this file
 * says what the keyframe of a blocked shot should show (sceneAxisExpectations), the blind judge's reply shape
 * (SceneAxisReplySchema: per person, where in the frame and which way they face), and what code makes of the reply
 * (sceneAxisProblems: a crossed line = one SOFT gate problem with a redraw hint). Pure.
 */

export type ScreenWay = "left" | "right";
/** One person the keyframe should show, with the screen direction the scene keeps for them. */
export type AxisPerson = {
  /** P1, P2, ... (what the judge answers by; it never sees the expected way) */
  id: string;
  characterId: string;
  name: string;
  /** what the judge is told to look for: the name and a short look (no direction) */
  label: string;
  expected: ScreenWay;
  /** "shot" = this shot's own planned facing; "scene" = the side the scene keeps for them (their singles, the eye line) */
  source: "shot" | "scene";
};

const opp = (w: ScreenWay): ScreenWay => (w === "left" ? "right" : "left");
const way = (f: unknown): ScreenWay | undefined => (f === "left" || f === "right" ? f : undefined);

/**
 * The people of a blocked shot with a known screen direction, or [] (no blocking map, no people, an unblocked plan,
 * or nobody with a left / right facing in the scene: a three-quarter view has no screen side). The scene's side of a
 * person comes from their first single in the scene (as checkSceneAxis), else the opposite of an eye-line partner's.
 */
export function sceneAxisExpectations(plan: ShotList, shotId: string): AxisPerson[] {
  const shot = plan.shots.find((s) => s.id === shotId);
  if (!shot || !shot.characterIds.length) return [];
  const b = blockingFor(plan, shot);
  if (!b) return [];
  const sceneWay = new Map<string, ScreenWay>();
  for (const s of [...plan.shots].sort((x, y) => x.order - y.order)) {
    if (s.characterIds.length !== 1 || blockingFor(plan, s) !== b) continue;
    const w = way(resolveSpec(plan, s).facing);
    if (w && !sceneWay.has(s.characterIds[0]!)) sceneWay.set(s.characterIds[0]!, w);
  }
  for (const e of b.eyeLines) {
    const from = sceneWay.get(e.from), to = sceneWay.get(e.to);
    if (from && !to) sceneWay.set(e.to, opp(from));
    if (to && !from) sceneWay.set(e.from, opp(to));
  }
  const own = shot.characterIds.length === 1 ? way(resolveSpec(plan, shot).facing) : undefined;
  const out: AxisPerson[] = [];
  for (const id of shot.characterIds) {
    const expected = own ?? sceneWay.get(id);
    if (!expected) continue;
    const c = (plan.characters ?? []).find((x) => x.id === id);
    const name = c?.name ?? id;
    const look = c?.appearance ? [c.appearance.hair, c.appearance.outfit].filter(Boolean).join(", ") : c?.description ?? "";
    out.push({ id: `P${out.length + 1}`, characterId: id, name, label: `${name}${look ? ` (${look.slice(0, 100)})` : ""}`, expected, source: own ? "shot" : "scene" });
  }
  return out;
}

const yn = z.enum(["yes", "no", "unclear"]);
/** The blind judge's reply: for each person, visible, where in the frame, which way they face (screen-left = toward the frame's left edge). */
export const SceneAxisReplySchema = z.object({
  note: z.string(),
  people: z.array(z.object({
    id: z.string(),
    visible: yn,
    side: z.enum(["left", "centre", "right", "unclear"]),
    facing: z.enum(["screen-left", "screen-right", "camera", "away", "unclear"]),
  })),
});
export type SceneAxisReply = z.infer<typeof SceneAxisReplySchema>;

/** Repair check: one answer per person asked about. */
export function checkSceneAxisReply(reply: SceneAxisReply, people: readonly Pick<AxisPerson, "id">[]): string[] {
  return people.filter((p) => !reply.people.some((r) => r.id === p.id)).map((p) => `"people" is missing "${p.id}": answer every person`);
}

/** The soft-problem prefix (keyframeGate's isSoftProblem lists "screen direction"). */
export const SCREEN_DIRECTION_PROBLEM = "screen direction doesn't match the plan";

/**
 * A crossed line, read from the judge's reply: a person seen facing the other screen side than the scene keeps, or two
 * people who face each other standing on the wrong sides of the frame (the one facing screen-right belongs on the left).
 * Each is one SOFT problem (redraw; the try may still be picked as the last resort). "unclear", not visible, facing
 * the camera or away: nothing is reported (no screen side to compare). Pure.
 */
export function sceneAxisProblems(people: readonly AxisPerson[], reply: SceneAxisReply): string[] {
  const out: string[] = [];
  const seen = (p: AxisPerson) => reply.people.find((r) => r.id === p.id && r.visible === "yes");
  const hint = "redraw from the same side of the line as the scene's other shots";
  for (const p of people) {
    const r = seen(p);
    const read = r?.facing === "screen-left" ? "left" : r?.facing === "screen-right" ? "right" : undefined;
    if (read && read !== p.expected) out.push(`${SCREEN_DIRECTION_PROBLEM}: ${p.name} faces screen-${read}, but in this scene they face screen-${p.expected} (the camera crossed the 180-degree line): ${hint}, ${p.name} facing screen-${p.expected}`);
  }
  // two people facing each other: the one who faces screen-right stands left of the one who faces screen-left
  const rightward = people.find((p) => p.expected === "right"), leftward = people.find((p) => p.expected === "left");
  if (rightward && leftward && !out.length) {
    const a = seen(rightward)?.side, b = seen(leftward)?.side;
    if ((a === "right" && (b === "left" || b === "centre")) || (a === "centre" && b === "left")) {
      out.push(`${SCREEN_DIRECTION_PROBLEM}: ${rightward.name} stands on the frame's ${a} and ${leftward.name} on the ${b}, swapped against the scene's other shots (the camera crossed the 180-degree line): ${hint}, ${rightward.name} on the left facing screen-right, ${leftward.name} on the right facing screen-left`);
    }
  }
  return out;
}
