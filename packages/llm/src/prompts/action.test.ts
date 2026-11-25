/**
 * Action motion item 7: the "action" STYLE block reaches the planner, and the repair loop sends checkAction's errors back
 * (a fake planner: the first reply puts two strikes in one shot with no contact; the repair splits them). $0.
 */
import { describe, expect, it } from "vitest";
import { checkAction, ShotListSchema } from "@frameloop/shared";
import { LlmClient, type LlmTransport } from "../index";
import { ACTION, agentPlanPrompt } from "./shotlist";

const base = { text: "Two street fighters settle it on a wet rooftop.", durationSec: 20, aspect: "16:9", references: [], clipSec: 5, shots: { min: 5, max: 6 } };

const person = (id: string, name: string) => ({ id, name, description: `${name}, a fictional fighter`, appearance: { face: "oval face", hair: "short dark hair", build: "athletic", outfit: "grey hoodie", footwear: "white trainers", accessories: [] } });
const sh = (order: number, id: string, action: string, spec: Record<string, unknown>, characterIds = ["c1", "c2"]) => ({ id, order, characterIds, subjectIds: [], locationId: "l1", firstFrame: `frame ${id}`, action, camera: "medium", angle: "eye_level", facing: "side", cameraMove: "handheld", weight: order === 1 ? 3 : 1, motion: "live", spec });
const reply = (shots: unknown[]) => JSON.stringify({ title: "Rooftop", characters: [person("c1", "Ren"), person("c2", "Kai")], subjects: [], locations: [{ id: "l1", name: "Rooftop", description: "a wet rooftop at night", interior: false }], shots });
const BAD = reply([
  sh(1, "s1", "they circle each other", { beat: "setup", size: "wide", cutSec: 4 }),
  sh(2, "s2", "Ren punches Kai and kicks him in the ribs", { size: "medium", cutSec: 2 }),
  sh(3, "s3", "Kai staggers back", { beat: "reaction", size: "medium", cutSec: 3 }, ["c2"]),
]);
const GOOD = reply([
  sh(1, "s1", "they circle each other", { beat: "setup", size: "wide", cutSec: 4 }),
  sh(2, "s2", "Ren winds up a hard right cross", { beat: "attack", size: "medium", third: "centre", cutSec: 2 }),
  sh(3, "s3", "Ren punches Kai in the jaw", { beat: "impact", size: "medium_wide", third: "centre", cutSec: 2.5, contact: { what: "Ren's fist meets Kai's jaw", at: 0.55, hit: "punch" } }),
  sh(4, "s4", "Kai staggers back", { beat: "reaction", size: "medium", cutSec: 3 }, ["c2"]),
]);

describe("the action style block", () => {
  it("is in the action plan prompt only", () => {
    const p = agentPlanPrompt({ ...base, style: "action" });
    expect(p).toContain(`<STYLE>\n${ACTION}\n</STYLE>`);
    expect(agentPlanPrompt({ ...base, workflow: "action" })).toContain("ONE STRIKE PER SHOT");
    expect(agentPlanPrompt(base)).not.toContain("ONE STRIKE PER SHOT");
    expect(ACTION).toMatch(/hidden-camera "no exaggerated poses" rule is relaxed for the fight only/);
    expect(ACTION).toMatch(/never for speed alone/);
  });

  it("the repair loop fixes a two-strike, no-contact shot from checkAction's errors", async () => {
    const prompts: string[] = [];
    const fake: LlmTransport = { name: "fake", async complete(req) { prompts.push(req.prompt); return { text: prompts.length === 1 ? BAD : GOOD, inputTokens: 0, outputTokens: 0, model: "fake" }; } };
    const check = (l: unknown) => checkAction({ ...ShotListSchema.parse(l), style: "action" });
    const r = await new LlmClient(fake).structured(ShotListSchema, { purpose: "shotlist", system: "s", prompt: agentPlanPrompt({ ...base, style: "action" }), check });
    expect(r.repairs).toBe(1);
    expect(prompts[1]).toMatch(/shot s2 has 2 strikes/);
    expect(prompts[1]).toMatch(/lands a hit \("punches"\) but has no "spec.contact"/);
    expect(check(r.value)).toEqual([]);
  });
});
