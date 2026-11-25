/**
 * Action motion items 7 + 8: the "action" plan style (checkAction in the repair loop) and the fast-action prompt wording.
 * Plans below stand in for the planner LLM's replies (fake plans: one good, one per failure). $0, no model call.
 */
import { describe, expect, it } from "vitest";
import { checkAction, fastActionShot, fastMoveWords, hitsIn, stripSlowWords } from "./action";
import { bestOfApplies } from "./clipCheck";
import { compileGeminiKeyframePrompt, compileKeyframePrompt, compileVeoPrompt, compileVideoPrompt } from "./compilePrompt";
import { checkShotList, ShotListSchema, type ShotList } from "./shotList";
import { resolveSpec, VEO_MOVE, WAN_MOVE } from "./shotSpec";
import { checksFor, plannerBlocksFor, suggestWorkflow, WORKFLOW_IDS, workflowFor, WORKFLOWS } from "./workflows";

const person = (id: string, name: string) => ({ id, name, description: `${name}, a fictional fighter`, appearance: { face: "oval face", hair: "short dark hair", build: "athletic", outfit: "grey hoodie, black track pants", footwear: "white trainers", accessories: [] } });
type S = Partial<ShotList["shots"][number]> & { id: string; spec?: ShotList["shots"][number]["spec"] };
const shot = (i: number, s: S) => ({ order: i + 1, characterIds: ["c1", "c2"], subjectIds: [], locationId: "l1", firstFrame: `frame ${s.id}`, action: "they circle each other", camera: "medium" as const, angle: "eye_level" as const, facing: "side" as const, cameraMove: "handheld" as const, weight: 2, durationSec: 5, motion: "live" as const, ...s });

/** The good plan: setup, attack, impact (best angle) + a double hit, reaction, reset; skewed lengths, centred fast shots. */
const GOOD: S[] = [
  { id: "s1", action: "the two fighters circle each other on the wet rooftop", weight: 3, spec: { beat: "setup", size: "wide", third: "centre", cutSec: 4 } },
  { id: "s2", action: "Ren winds up and swings a hard right cross", weight: 1, spec: { beat: "attack", size: "medium", third: "centre", intensity: "fast", cutSec: 2 } },
  { id: "s3", action: "Ren punches Kai in the jaw", weight: 1, spec: { beat: "impact", size: "medium_wide", third: "centre", intensity: "fast", cutSec: 2.5, contact: { what: "Ren's fist meets Kai's jaw", at: 0.55, hit: "punch", hero: true } } },
  { id: "s4", action: "Ren punches Kai in the jaw, seen from low", characterIds: ["c2"], weight: 1, spec: { beat: "impact", size: "close", cameraHeight: "ground", third: "centre", cutSec: 1.5, contact: { what: "Ren's fist meets Kai's jaw", at: 0.5, hit: "punch" } } },
  { id: "s5", action: "Kai staggers back against the railing, hand to his face", characterIds: ["c2"], weight: 2, spec: { beat: "reaction", size: "medium", third: "left", cutSec: 3 } },
  { id: "s6", action: "Ren steps back, breathing hard, fists still raised", characterIds: ["c1"], weight: 3, spec: { beat: "reset", size: "medium_wide", third: "right" } },
];
const plan = (shots: S[], extra: Partial<ShotList> = {}): ShotList => ShotListSchema.parse({
  title: "Rooftop", characters: [person("c1", "Ren"), person("c2", "Kai")], subjects: [],
  locations: [{ id: "l1", name: "Rooftop", description: "a wet Hong Kong rooftop at night, water tanks, neon signs below", interior: false, light: "night, magenta neon from the signs below" }],
  shots: shots.map((s, i) => shot(i, s)), style: "action", workflow: "action", specVersion: 2, ...extra,
});
const edit = (i: number, patch: S | ((s: S) => S)) => GOOD.map((s, j) => (j === i ? (typeof patch === "function" ? patch(s) : { ...s, ...patch }) : s));

describe("the action preset", () => {
  it("is registered, maps from the old style field, and carries its planner block + check", () => {
    expect(WORKFLOW_IDS).toContain("action");
    expect(WORKFLOWS.action.label).toBe("Action");
    expect(workflowFor({ style: "action" })).toBe("action");
    expect(plannerBlocksFor({ workflow: "action" })).toEqual(["action"]);
    expect(checksFor({ style: "action" })).toEqual(["action"]);
    expect(suggestWorkflow("a fist fight on a rooftop", WORKFLOW_IDS)?.id).toBe("action");
    expect(suggestWorkflow("a car chase through Mumbai", WORKFLOW_IDS)?.id).toBe("action");
    expect(suggestWorkflow("she kicks off her shoes at home", WORKFLOW_IDS)).toBeUndefined();
  });
});

describe("checkAction (the repair loop)", () => {
  it("the good plan passes, also inside checkShotList", () => {
    expect(checkAction(plan(GOOD))).toEqual([]);
    expect(checkShotList(plan(GOOD), { durations: false }).filter((e) => e.startsWith("action style"))).toEqual([]);
  });
  it("only runs on the action style", () => {
    expect(checkAction({ ...plan(edit(2, { action: "he punches and kicks him" })), style: "default" })).toEqual([]);
  });
  it("one strike per shot", () => {
    const e = checkAction(plan(edit(2, { action: "Ren punches Kai and then kicks him in the ribs" })));
    expect(e.join("\n")).toMatch(/shot s3 has 2 strikes.*ONE strike per shot/);
    expect(hitsIn("Ren punches Kai and then kicks him in the ribs")).toEqual(["punches", "kicks him"]);
  });
  it("a named hit without spec.contact, and contact on the wrong beat", () => {
    expect(checkAction(plan(edit(2, (s) => ({ ...s, spec: { ...s.spec, contact: undefined } })))).join("\n")).toMatch(/shot s3 lands a hit \("punches"\) but has no "spec.contact"/);
    const onReaction = checkAction(plan(edit(4, (s) => ({ ...s, spec: { ...s.spec, contact: { what: "his back hits the railing" } } }))));
    expect(onReaction.join("\n")).toMatch(/shot s5 plans a contact .* "spec.beat" is "reaction"/);
  });
  it("attack -> impact -> reaction", () => {
    expect(checkAction(plan(edit(1, (s) => ({ ...s, spec: { ...s.spec, beat: "setup" } })))).join("\n")).toMatch(/impact shot s3 has no attack before it/);
    expect(checkAction(plan(edit(4, (s) => ({ ...s, spec: { ...s.spec, beat: "reset" } })))).join("\n")).toMatch(/after the hit in shot s4 comes a "reaction" shot/);
    expect(checkAction(plan(GOOD.slice(0, 4))).join("\n")).toMatch(/the film ends on the hit in shot s4/);
  });
  it("a double hit needs a second angle", () => {
    const e = checkAction(plan(edit(3, (s) => ({ ...s, characterIds: ["c1", "c2"], spec: { ...s.spec, size: "medium_wide", cameraHeight: undefined, facing: undefined } }))));
    expect(e.join("\n")).toMatch(/s3 and s4 show the same blow twice .* same angle/);
  });
  it("the best angle: the blow's first angle shows both, medium-wide", () => {
    const e = checkAction(plan(edit(2, (s) => ({ ...s, characterIds: ["c1"], spec: { ...s.spec, size: "close" } }))));
    expect(e.join("\n")).toMatch(/show attacker and target together/);
    expect(e.join("\n")).toMatch(/impact shot s3 is "close"; the blow's first angle is the best angle/);
  });
  it("centred fast passages, the hit lands, moderated moves", () => {
    expect(checkAction(plan(edit(1, (s) => ({ ...s, spec: { ...s.spec, third: "right" } })))).join("\n")).toMatch(/shot s2 is a fast passage; keep the subject centred/);
    expect(checkAction(plan(edit(2, (s) => ({ ...s, spec: { ...s.spec, cutSec: 1 } })))).join("\n")).toMatch(/let the hit land/);
    expect(checkAction(plan(edit(1, { action: "Ren launches an explosive spinning jumping kick" }))).join("\n")).toMatch(/moderate the move/);
  });
  it("lengths are never constant; beats are planned", () => {
    const flat = GOOD.map((s) => ({ ...s, weight: 2, spec: { ...s.spec, cutSec: 3 } }));
    expect(checkAction(plan(flat)).join("\n")).toMatch(/every shot has the same length/);
    expect(checkAction(plan(GOOD.map((s) => ({ ...s, action: "they circle", spec: { size: s.spec?.size } })))).join("\n")).toMatch(/plan the choreography beats/);
  });
  it("a field the user edited is never reported (the edit lock)", () => {
    expect(checkAction(plan(edit(1, (s) => ({ ...s, spec: { ...s.spec, third: "right", userFields: ["third"] } }))))).toEqual([]);
  });
});

describe("fast-action prompt wording (research item 8)", () => {
  const p = plan(GOOD);
  const spec = (id: string) => resolveSpec(p, p.shots.find((s) => s.id === id)!);
  it("only action-style fast / attack / impact / contact shots", () => {
    expect(fastActionShot(spec("s3"))).toBe(true);
    expect(fastActionShot(spec("s2"))).toBe(true);
    expect(fastActionShot(spec("s6"))).toBe(false); // a calm reset
    expect(fastActionShot({ ...spec("s3"), style: "default" })).toBe(false);
  });
  it("drops 'slowly' from the move words", () => {
    expect(fastMoveWords(WAN_MOVE.push_in)).toBe("The camera pushes in steadily toward the subject");
    expect(fastMoveWords(WAN_MOVE.pan_left)).toBe("The camera pans to the left");
    expect(fastMoveWords(VEO_MOVE.push_in)).toBe("Steady dolly push-in toward the subject");
    expect(fastMoveWords(VEO_MOVE.pan_right)).toBe("Smooth pan to the right");
  });
  it("the impact shot: real-time pace + impact words, no slow / dreamy / cinematic words", () => {
    const s3 = { ...spec("s3"), move: "push_in" as const, mood: "dreamy, tense" };
    for (const v of [compileVideoPrompt(s3), compileVeoPrompt(s3)]) {
      expect(v).toMatch(/Real-time pace/);
      expect(v).toMatch(/Impact: Ren's fist meets Kai's jaw, a hard moment of contact/);
      expect(v).not.toMatch(/\b(slowly|slow|dreamy|cinematic)\b/i);
      expect(v).toMatch(/Fast, energetic movement/);
    }
    expect(compileVeoPrompt(s3)).toMatch(/^Live-action shot that starts exactly/);
  });
  it("speed alone gets the pace words, never the impact words (real-hit-only)", () => {
    const run = { ...spec("s6"), action: "Ren sprints across the rooftop", intensity: "fast" as const, beat: undefined };
    expect(compileVideoPrompt(run)).toMatch(/Real-time pace/);
    expect(compileVideoPrompt(run)).not.toMatch(/Impact:/);
  });
  it("the user's own camera words stay verbatim", () => {
    const s3 = { ...spec("s3"), moveText: "a slow push in on the fist" };
    expect(compileVideoPrompt(s3)).toContain("Camera: a slow push in on the fist.");
  });
  it("other shots and styles are unchanged", () => {
    const s6 = spec("s6");
    expect(compileVideoPrompt(s6)).toBe(compileVideoPrompt({ ...s6, style: "default" }));
    expect(compileVeoPrompt(s6)).toMatch(/^Cinematic live-action shot/);
  });
  it("the keyframe of an attack / impact frame is committed action; others not", () => {
    expect(compileKeyframePrompt(spec("s2"))).toMatch(/A frame from a real fight/);
    expect(compileGeminiKeyframePrompt(spec("s3"))).toMatch(/instant before contact/);
    expect(compileGeminiKeyframePrompt(spec("s5"))).not.toMatch(/real fight/);
  });
  it("stripSlowWords tidies what it removes", () => {
    expect(stripSlowWords("Mood: dreamy, tense.")).toBe("Mood: tense.");
    expect(stripSlowWords("Cinematic live-action shot.")).toBe("Live-action shot.");
  });
});

describe("best-of", () => {
  it("whip pans get two takes now", () => {
    expect(bestOfApplies({ move: "whip_pan" })).toBe(true);
    expect(bestOfApplies({ move: "push_in", move2: "whip_pan" })).toBe(true);
    expect(bestOfApplies({ move: "push_in" })).toBe(false);
  });
});
