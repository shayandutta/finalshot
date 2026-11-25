/**
 * WORKFLOWS_PLAN Phase 4 DoD (fake LLM, $0): the canonical prompt plans a film that passes checkTransition; malformed
 * plans get the right repair messages through the real repair loop (FixtureTransport + LlmClient.structured).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkContinuity, checkShotList, checkTransition, normalizePlan, normalizeShotListJson, ShotListSchema, type ShotList } from "@frameloop/shared";
import { FixtureTransport, LlmClient } from "../index";
import { agentPlanPrompt, SHOTLIST_SYSTEM, transitionBlock } from "./shotlist";

const fixtures = join(__dirname, "../../../../fixtures/llm");
const CANON = "@arun sits at his desk in his small bedroom recording a video on his phone. He snaps his fingers and suddenly he's standing in the middle of a busy Tokyo street at night, neon billboards, crowds, taxis.";
const good = (): ShotList => ShotListSchema.parse(JSON.parse(readFileSync(join(fixtures, "shotlist/transition-tokyo.json"), "utf8")));
const asTransition = (l: ShotList): ShotList => normalizePlan({ ...l, style: "transition", workflow: "transition", specVersion: 2 });
/** The planner's repair-loop checks for this film (as chat.service runs them, minus the user-text checks). */
const planChecks = (l: ShotList) => { const full = asTransition(l); return [...checkShotList(full, { story: true, durations: false }), ...checkContinuity(full)]; };

describe("transitionBlock", () => {
  it("Tokyo gets the gold pack: left-hand traffic, Japanese signs, no brands, the scramble crossing", () => {
    const b = transitionBlock(CANON);
    expect(b).toMatch(/TWO WORLDS/);
    expect(b).toMatch(/snap_flash/);
    expect(b).toMatch(/PLACE PACK: Tokyo/);
    expect(b).toMatch(/drives on the LEFT/);
    expect(b).toMatch(/Japanese/);
    expect(b).toMatch(/never a real brand/);
    expect(b).toMatch(/scramble crossing/);
  });
  it("rain in the words picks the rain variant; an alley picks the izakaya alley", () => {
    expect(transitionBlock("he blinks and he's in a rainy Tokyo alley with lanterns")).toMatch(/Weather: light rain[\s\S]*Narrow|lantern/);
    expect(transitionBlock("he blinks and he's in a Tokyo alley with lanterns")).toMatch(/Main place: a narrow Tokyo drinking alley/);
  });
  it("any other place: the planner writes the fingerprint itself with the same fields (no hardcoded Tokyo)", () => {
    const b = transitionBlock("she snaps and she's in a Moroccan souk");
    expect(b).not.toMatch(/Tokyo/);
    expect(b).toMatch(/side of the road traffic drives on/);
  });
  it("the planner prompt carries the block only for the transition workflow (other styles unchanged: parity snapshots)", () => {
    const p = agentPlanPrompt({ text: CANON, durationSec: 30, aspect: "9:16", references: [], workflow: "transition" });
    expect(p).toMatch(/<STYLE>\nRoom to anywhere/);
    expect(agentPlanPrompt({ text: CANON, durationSec: 30, aspect: "9:16", references: [] })).not.toMatch(/Room to anywhere/);
    expect(agentPlanPrompt({ text: CANON, durationSec: 30, aspect: "9:16", references: [], style: "transition" })).toMatch(/Room to anywhere/);
  });
});

describe("checkTransition on the canonical plan", () => {
  it("the canonical Room-to-Tokyo plan passes checkTransition and every other plan check", () => {
    expect(checkTransition(asTransition(good()), { durations: false })).toEqual([]);
    expect(planChecks(good())).toEqual([]);
  });
  it("other styles never run it", () => {
    const l = good();
    l.shots[1]!.spec!.transitionOut = undefined;
    expect(checkShotList(normalizePlan({ ...l, specVersion: 2 }), { durations: false }).join(" ")).not.toMatch(/transition film/);
  });
});

describe("checkTransition: each malformed plan gets the message the planner can act on", () => {
  const mutate = (f: (l: ShotList) => void) => { const l = good(); f(l); return checkTransition(asTransition(l), { durations: false }).join("\n"); };
  it("no switch", () => expect(mutate((l) => { l.shots[1]!.spec!.transitionOut = undefined; })).toMatch(/plan ONE world switch/));
  it("two switches", () => expect(mutate((l) => { l.shots[0]!.spec!.transitionOut = "whip_pan"; })).toMatch(/exactly ONE world switch; got 2/));
  it("the switch is the last shot", () => expect(mutate((l) => { l.shots = l.shots.slice(0, 2); })).toMatch(/is the last shot: plan 3 to 5 world-B shots/));
  it("world A's place after the switch", () => expect(mutate((l) => { l.shots[3]!.locationId = "l1"; })).toMatch(/sh4 is after the switch but set in world A's place/));
  it("the hero missing from world A", () => expect(mutate((l) => { l.shots[0]!.characterIds = []; })).toMatch(/world-A shot sh1 must show the hero/));
  it("the first world-B shot without the hero", () => expect(mutate((l) => { l.shots[2]!.characterIds = []; })).toMatch(/first world-B shot sh3 must show the hero/));
  it("the reveal is not wide", () => expect(mutate((l) => { l.shots[2]!.spec!.size = "medium"; l.shots[2]!.camera = "medium"; })).toMatch(/world B is revealed wide: make sh3 a wide shot/));
  it("no trigger in the action", () => expect(mutate((l) => { l.shots[1]!.action = "Arun talks to the phone and smiles."; l.shots[1]!.spec!.actionEnd = "smiling at the phone"; l.shots[1]!.endState = "smiling"; })).toMatch(/snap flash switch needs its trigger/));
  it("a blink that is not an eye close-up", () => expect(mutate((l) => { l.shots[1]!.spec!.transitionOut = "blink"; l.shots[1]!.spec!.actionEnd = "he blinks, eyes closing"; l.shots[1]!.spec!.size = "medium"; l.shots[1]!.camera = "medium"; })).toMatch(/a blink switch is an eye close-up/));
  it("a phone portal that does not push in", () => expect(mutate((l) => { l.shots[1]!.spec!.transitionOut = "phone_portal"; l.shots[1]!.spec!.actionEnd = "the phone screen fills the frame"; l.shots[1]!.spec!.move = "handheld"; })).toMatch(/phone portal pushes into the phone/));
  it("after a world_swap the reveal is the second world-B shot", () => {
    const msg = mutate((l) => { l.shots[1]!.spec!.transitionOut = "world_swap"; l.shots[3]!.spec!.size = "medium"; });
    expect(msg).toMatch(/make sh4 a wide shot/);
  });
  it("a world_swap needs at least 10 s of film (once lengths are set)", () => {
    const l = asTransition(good());
    l.shots[1]!.spec!.transitionOut = "world_swap";
    l.shots.forEach((s) => { s.durationSec = 1; });
    expect(checkTransition(l).join(" ")).toMatch(/needs a film of at least 10 s/);
  });
});

describe("the repair loop (fake LLM): a malformed first reply is repaired with checkTransition's messages", () => {
  it("the first reply has no switch; the repair prompt carries checkTransition's message; the second reply passes every check", async () => {
    const prompts: string[] = [];
    const t = new FixtureTransport(fixtures);
    const spy = { name: "spy", complete: async (req: Parameters<FixtureTransport["complete"]>[0]) => { prompts.push(req.prompt); return t.complete(req); } };
    const llm = new LlmClient(spy);
    const r = await llm.structured(ShotListSchema, {
      purpose: "shotlist", system: SHOTLIST_SYSTEM, normalize: normalizeShotListJson, maxRepairs: 2,
      prompt: `${agentPlanPrompt({ text: CANON, durationSec: 30, aspect: "9:16", references: [], workflow: "transition" })}\n[fixture:transition-repair]`,
      check: (l) => planChecks(l),
    });
    expect(r.repairs).toBe(1);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toMatch(/transition film: plan ONE world switch/);
    expect(planChecks(r.value)).toEqual([]);
  });
});

describe("placeResearch (Phase 6c): a pack for any place, in the Tokyo pack's shape", () => {
  it("the system prompt carries the Tokyo gold pack as its example; the fake LLM's reply is a valid generated pack", async () => {
    const { PLACE_RESEARCH_SYSTEM, placeResearchPrompt } = await import("./placeResearch");
    const { PlacePackSchema } = await import("@frameloop/shared");
    expect(PLACE_RESEARCH_SYSTEM).toMatch(/"id":"tokyo"/);
    const llm = new LlmClient(new FixtureTransport(fixtures));
    const r = await llm.structured(PlacePackSchema, { purpose: "place_research", system: PLACE_RESEARCH_SYSTEM, prompt: placeResearchPrompt("she snaps her fingers and she's in a Moroccan souk") });
    expect(r.value.source).toBe("generated");
    expect(r.value.traffic.side).toBeNull();
  });
  it("transitionBlock uses the generated pack when no hand-written one fits; a hand-written one still wins", async () => {
    const { PlacePackSchema } = await import("@frameloop/shared");
    const souk = PlacePackSchema.parse(JSON.parse(readFileSync(join(fixtures, "place_research/default.json"), "utf8")));
    const b = transitionBlock("she snaps her fingers and she's in a Moroccan souk", souk);
    expect(b).toMatch(/PLACE PACK: a Moroccan souk/);
    expect(b).toMatch(/No road traffic here/);
    expect(transitionBlock(CANON, souk)).toMatch(/PLACE PACK: Tokyo/);
  });
  it("the costume rule is in the block (a named outfit for the new world, never across world_swap or blink)", () => {
    expect(transitionBlock(CANON)).toMatch(/"costumes"/);
  });
});
