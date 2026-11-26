import { LlmClient, QuotaExceededError, SCENE_AXIS_SYSTEM, type LlmRequest, type LlmTransport } from "@frameloop/llm";
import { ShotListSchema, type AxisPerson } from "@frameloop/shared";
import type { Node } from "@frameloop/db";
import { describe, expect, it } from "vitest";
import { isSoftProblem } from "./keyframeGate";
import { checkSceneAxisImage, sceneAxisFor } from "./sceneAxisGate";

/** Gap #15: the 180-degree line on the keyframe image, with a fake judge and a fake session ($0, no DB, no network). */

function fakeLlm(answer: (req: LlmRequest) => unknown) {
  const calls: LlmRequest[] = [];
  const transport = {
    name: "fake",
    complete: async (req: LlmRequest) => {
      calls.push(req);
      const a = answer(req);
      if (a instanceof Error) throw a;
      return { text: typeof a === "string" ? a : JSON.stringify(a), inputTokens: 0, outputTokens: 0, model: "gemini-3.5-flash" };
    },
  } as LlmTransport;
  return { llm: new LlmClient(transport), calls };
}

const person = (id: string, name: string) => ({ id, name, description: `${name}, fictional`, appearance: { face: "oval", hair: "dark bob", build: "slim", outfit: "coat", footwear: "loafers", accessories: [] } });
const shot = (order: number, id: string, characterIds: string[], spec: Record<string, unknown>) => ({ id, order, characterIds, subjectIds: [], locationId: "l1", firstFrame: `frame ${id}`, action: "they talk", camera: "medium", angle: "eye_level", facing: "side", cameraMove: "static", weight: 2, durationSec: 4, motion: "live", spec });
const PLAN = ShotListSchema.parse({
  title: "Counter", characters: [person("c1", "Mona"), person("c2", "The Clerk")], subjects: [],
  locations: [{ id: "l1", name: "Shop", description: "a pastel shop", interior: true }],
  blocking: [{ locationId: "l1", positions: [{ id: "c1", where: "front" }, { id: "c2", where: "behind" }], eyeLines: [{ from: "c1", to: "c2" }] }],
  shots: [shot(1, "s1", ["c1", "c2"], { size: "wide" }), shot(2, "s2", ["c1"], { size: "medium", facing: "right" }), shot(3, "s3", [], { size: "close" })],
  specVersion: 2,
});
const prisma = (plan: unknown) => ({ quickstartSession: { findFirst: async () => ({ plan }) } }) as never;
const node = (planKey: string, o: Partial<Node> = {}) => ({ id: `kf-${planKey}`, projectId: "p1", type: "shot_keyframe", planKey, params: {}, ...o }) as unknown as Node;
const mona: AxisPerson = { id: "P1", characterId: "c1", name: "Mona", label: "Mona (dark bob, coat)", expected: "right", source: "shot" };

describe("sceneAxisFor (the keyframe gate's entry)", () => {
  it("a blocked single facing the wrong way -> one soft problem; the judge never sees the expected side", async () => {
    const { llm, calls } = fakeLlm(() => ({ note: "a woman at a counter", people: [{ id: "P1", visible: "yes", side: "centre", facing: "screen-left" }] }));
    const r = await sceneAxisFor({ llm, prisma: prisma(PLAN) }, node("s2"), Buffer.from("png"), { projectId: "p1" });
    expect(r!.problems).toEqual([expect.stringMatching(/^screen direction doesn't match the plan: Mona faces screen-left, but in this scene they face screen-right .*180-degree line\): redraw/)]);
    expect(r!.problems.every(isSoftProblem)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.system).toBe(SCENE_AXIS_SYSTEM);
    expect(calls[0]!.purpose).toBe("continuity");
    expect(calls[0]!.prompt).toBe("One image. Answer for each of these 1 people:\nP1: Mona (dark bob, coat)");
    expect(calls[0]!.prompt).not.toMatch(/right|left/);
  });
  it("the line kept -> no problem; the master checks both people", async () => {
    const { llm } = fakeLlm(() => ({ note: "two at a counter", people: [{ id: "P1", visible: "yes", side: "left", facing: "screen-right" }, { id: "P2", visible: "yes", side: "right", facing: "screen-left" }] }));
    const r = await sceneAxisFor({ llm, prisma: prisma(PLAN) }, node("s1"), Buffer.from("png"), { projectId: "p1" });
    expect(r!.people.map((p) => p.expected)).toEqual(["right", "left"]);
    expect(r!.problems).toEqual([]);
  });
  it("nothing to check: an insert, an unblocked or missing plan, a non-keyframe node (no judge call)", async () => {
    const { llm, calls } = fakeLlm(() => { throw new Error("should not be called"); });
    expect(await sceneAxisFor({ llm, prisma: prisma(PLAN) }, node("s3"), Buffer.from("x"), { projectId: "p1" })).toBeUndefined();
    expect(await sceneAxisFor({ llm, prisma: prisma({ ...PLAN, blocking: [] }) }, node("s2"), Buffer.from("x"), { projectId: "p1" })).toBeUndefined();
    expect(await sceneAxisFor({ llm, prisma: prisma(null) }, node("s2"), Buffer.from("x"), { projectId: "p1" })).toBeUndefined();
    expect(await sceneAxisFor({ llm, prisma: prisma(PLAN) }, node("s2", { type: "shot_video" } as Partial<Node>), Buffer.from("x"), { projectId: "p1" })).toBeUndefined();
    expect(calls).toHaveLength(0);
  });
});

describe("checkSceneAxisImage: quota and fallback like the other gate judges", () => {
  it("a quota error passes through (the gate makes the keyframe wait)", async () => {
    const { llm } = fakeLlm(() => new QuotaExceededError("judge daily quota used up"));
    await expect(checkSceneAxisImage(llm, { image: Buffer.from("x"), people: [mona] })).rejects.toBeInstanceOf(QuotaExceededError);
  });
  it("a reply still malformed after the repairs is a warning, never a problem", async () => {
    const { llm } = fakeLlm(() => ({ note: "x", people: [] }));
    const r = await checkSceneAxisImage(llm, { image: Buffer.from("x"), people: [mona] });
    expect(r.problems).toEqual([]);
    expect(r.warnings).toEqual(["the 180-degree line could not be checked (malformed judge reply): not checked"]);
  });
});
