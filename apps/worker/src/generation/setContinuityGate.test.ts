import { LlmClient, QuotaExceededError, SET_CONTINUITY_SYSTEM, type LlmRequest, type LlmTransport } from "@frameloop/llm";
import type { Blocking } from "@frameloop/shared";
import type { Node } from "@frameloop/db";
import { describe, expect, it } from "vitest";
import { isSoftProblem } from "./keyframeGate";
import { checkSetContinuity, pickEarlier, setContinuityFor, setShotOf } from "./setContinuityGate";

/** Gap #8: the set-continuity check in the keyframe gate, with a fake judge and a fake graph ($0, no DB, no network). */

function fakeLlm(answer: (req: LlmRequest) => unknown) {
  const calls: LlmRequest[] = [];
  const transport = {
    name: "fake",
    complete: async (req: LlmRequest) => {
      calls.push(req);
      const a = answer(req);
      if (a instanceof Error) throw a;
      return { text: JSON.stringify(a), inputTokens: 0, outputTokens: 0, model: "gemini-3.5-flash" };
    },
  } as LlmTransport;
  return { llm: new LlmClient(transport), calls };
}

const shop: Blocking = {
  locationId: "shop", positions: [{ id: "mira", where: "behind the counter" }], eyeLines: [],
  props: [{ name: "the brass bell", where: "on the counter" }], signage: [{ text: "OPEN DAILY", where: "on the glass door" }],
};
const plan = {
  blocking: [shop],
  shots: [{ id: "s1", locationId: "shop" }, { id: "s2", locationId: "street" }, { id: "s3", locationId: "shop" }, { id: "s4", locationId: "shop", endState: "the bell lies on the floor" }, { id: "s5", locationId: "shop" }],
};
const spec = { time: "morning", setDressing: "lived-in", place: { id: "shop", name: "Shop", description: "a corner shop", interior: true }, wardrobe: [{ characterId: "mira", name: "Mira", outfit: "apron", look: "", state: "apron on" }] };
const node = (planKey: string, o: Partial<Node> = {}): Node => ({ id: `kf-${planKey}`, projectId: "p1", type: "shot_keyframe", planKey, status: "succeeded", outputKey: `kf/${planKey}.png`, params: { spec }, ...o }) as unknown as Node;

const items = (ids: string[], o: Record<string, unknown> = {}) => ids.map((id) => ({ id, earlierVisible: ["yes"], nowVisible: "yes", spotInView: "yes", same: "yes", differs: "", ...(id.startsWith("S") ? { wordsNow: "OPEN DAILY" } : {}), ...o }));

describe("setShotOf / pickEarlier", () => {
  it("a keyframe as the check sees it: plan place + scene + end state, spec light / dressing / wardrobe", () => {
    expect(setShotOf(node("s4"), plan)).toMatchObject({ shotId: "s4", locationId: "shop", interior: true, time: "morning", setDressing: "lived-in", wardrobe: [{ characterId: "mira", state: "apron on" }], changes: ["the bell lies on the floor"] });
    expect(setShotOf(node("nope"), plan)).toBeUndefined();
  });
  it("gap #17: the shot's planned impossible elements ride along as planned changes (the bell it acts on is not asked)", () => {
    const magic = node("s5", { params: { spec: { ...spec, surreal: [{ element: "the brass bell", behaviour: "rings by itself and floats up" }] } } } as Partial<Node>);
    const now = setShotOf(magic, plan)!;
    expect(now.surreal).toEqual(["the brass bell: rings by itself and floats up"]);
    expect(setShotOf(node("s5"), plan)!.surreal).toBeUndefined();
  });
  it("only approved keyframes of the same set; the nearest and the set's first one", () => {
    const now = setShotOf(node("s5"), plan)!;
    const earlier = [node("s4"), node("s3", { status: "running" } as Partial<Node>), node("s2"), node("s1")]; // nearest first
    expect(pickEarlier(now, earlier, plan).map((p) => p.shot.shotId)).toEqual(["s4", "s1"]);
    expect(pickEarlier(now, [node("s4", { outputKey: null } as Partial<Node>)], plan)).toEqual([]);
  });
});

describe("checkSetContinuity: one blind judge call, code decides", () => {
  const its = [
    { id: "P1", kind: "prop" as const, label: "the brass bell (on the counter)", hard: true },
    { id: "S1", kind: "sign" as const, label: "the sign or writing on the glass door", words: "OPEN DAILY", hard: true },
    { id: "L", kind: "light" as const, label: "the light", hard: false },
  ];
  const reply = (list: unknown[]) => ({ images: [{ note: "earlier" }, { note: "new" }], items: list });

  it("the judge is blind: no sign words in the request; earlier image first, the new one last", async () => {
    const { llm, calls } = fakeLlm(() => reply(items(["P1", "S1", "L"])));
    const r = await checkSetContinuity(llm, { now: Buffer.from("now"), earlier: [Buffer.from("before")], items: its, against: ["s1"], projectId: "p1" });
    expect(r).toMatchObject({ version: "setcontinuity-v1", problems: [], warnings: [], against: ["s1"], model: "gemini-3.5-flash" });
    expect(calls[0]!.system).toBe(SET_CONTINUITY_SYSTEM);
    expect(calls[0]!.purpose).toBe("continuity");
    expect(`${calls[0]!.system}\n${calls[0]!.prompt}`).not.toMatch(/OPEN|DAILY/);
    expect(calls[0]!.prompt).toContain("Image 1 is the earlier shot of the set; image 2 is the new shot.");
    expect(calls[0]!.images!.map((i) => String(i.data))).toEqual(["before", "now"]);
  });

  it("a missing prop is a hard gate problem, light drift a soft one (redraws, may be kept as the last resort)", async () => {
    const { llm } = fakeLlm(() => reply([...items(["S1"]), ...items(["P1"], { nowVisible: "no" }), ...items(["L"], { same: "no", differs: "lit from the other side" })]));
    const r = await checkSetContinuity(llm, { now: Buffer.from("now"), earlier: [Buffer.from("before")], items: its, against: ["s1"] });
    expect(r.problems).toHaveLength(2);
    expect(isSoftProblem(r.problems[0]!)).toBe(false);
    expect(r.problems[0]).toMatch(/^set continuity broken: the brass bell \(on the counter\) is gone/);
    expect(isSoftProblem(r.problems[1]!)).toBe(true);
    expect(r.problems[1]).toMatch(/^set continuity drift: the light differs from the earlier shot: lit from the other side/);
  });

  it("an unanswered item is repaired; a malformed reply after the repairs is a warning, not a check", async () => {
    const fixed = fakeLlm((req) => (req.attempt === 0 ? reply(items(["P1"])) : reply(items(["P1", "S1", "L"]))));
    expect((await checkSetContinuity(fixed.llm, { now: Buffer.from("n"), earlier: [Buffer.from("b")], items: its, against: ["s1"] })).problems).toEqual([]);
    expect(fixed.calls[1]!.prompt).toContain(`"items" is missing "S1"`);
    const bad = fakeLlm(() => ({ nope: 1 }));
    const r = await checkSetContinuity(bad.llm, { now: Buffer.from("n"), earlier: [Buffer.from("b")], items: its, against: ["s1"] });
    expect(r).toMatchObject({ problems: [], warnings: ["set continuity could not be checked (malformed judge reply): not checked"] });
  });

  it("quota passes through (the gate makes the keyframe wait, as with the other judges)", async () => {
    const { llm } = fakeLlm(() => new QuotaExceededError("all judges out", 1000));
    await expect(checkSetContinuity(llm, { now: Buffer.from("n"), earlier: [Buffer.from("b")], items: its, against: ["s1"] })).rejects.toBeInstanceOf(QuotaExceededError);
  });

  it("no items or no earlier image: no call", async () => {
    const { llm, calls } = fakeLlm(() => reply([]));
    expect((await checkSetContinuity(llm, { now: Buffer.from("n"), earlier: [], items: its, against: [] })).problems).toEqual([]);
    expect((await checkSetContinuity(llm, { now: Buffer.from("n"), earlier: [Buffer.from("b")], items: [], against: [] })).problems).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe("setContinuityFor (the gate's entry, fake graph)", () => {
  const deps = (llm: LlmClient) => ({
    llm,
    prisma: { quickstartSession: { findFirst: async () => ({ plan }) } },
    storage: { get: async (k: string) => Buffer.from(k) },
  }) as never;

  it("the first shot of a set: no earlier keyframe, no call", async () => {
    const { llm, calls } = fakeLlm(() => ({}));
    expect(await setContinuityFor(deps(llm), node("s1"), Buffer.from("now"), async () => [], { projectId: "p1" })).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("s5 vs s4 (nearest) and s1 (the set's first); the bell is a planned change (s4's end state), so it is not asked about", async () => {
    const { llm, calls } = fakeLlm(() => ({ images: [{ note: "a" }, { note: "b" }, { note: "c" }], items: ["S1", "D", "L", "W1"].map((id) => ({ id, earlierVisible: ["yes", "yes"], nowVisible: "yes", spotInView: "yes", same: "yes", differs: "", ...(id === "S1" ? { wordsNow: "OPEN DAILY" } : {}) })) }));
    const earlier = async () => [{ node: node("s4"), samePlace: true }, { node: node("s2"), samePlace: false }, { node: node("s1"), samePlace: true }];
    const r = await setContinuityFor(deps(llm), node("s5", { status: "running" } as Partial<Node>), Buffer.from("now"), earlier, { projectId: "p1" });
    expect(r).toMatchObject({ problems: [], against: ["s4", "s1"] });
    expect(r!.items.map((i) => i.id)).toEqual(["S1", "D", "L", "W1"]);
    expect(calls[0]!.images!.map((i) => String(i.data))).toEqual(["kf/s4.png", "kf/s1.png", "now"]);
  });

  it("Leftovers L1: same batch: an earlier shot of the set still being made is compared through its latest candidate; one with no image yet is named", async () => {
    const { llm, calls } = fakeLlm(() => ({ images: [{ note: "a" }, { note: "b" }, { note: "c" }], items: ["S1", "D", "L", "W1"].map((id) => ({ id, earlierVisible: ["yes", "yes"], nowVisible: "yes", spotInView: "yes", same: "yes", differs: "", ...(id === "S1" ? { wordsNow: "OPEN DAILY" } : {}) })) }));
    const jobs: Record<string, unknown> = { "kf-s4": { request: { batch: { round: 2, phase: "wait", candidates: [{ key: "cand/s4-0.png" }, { key: "cand/s4-1.png" }] } } } };
    const d = { llm, prisma: { quickstartSession: { findFirst: async () => ({ plan }) }, job: { findFirst: async ({ where }: { where: { nodeId: string } }) => jobs[where.nodeId] ?? null } }, storage: { get: async (k: string) => Buffer.from(k) } } as never;
    const earlier = async () => [{ node: node("s4", { status: "running", outputKey: null } as Partial<Node>), samePlace: true }, { node: node("s1"), samePlace: true }];
    const r = await setContinuityFor(d, node("s5", { status: "running" } as Partial<Node>), Buffer.from("now"), earlier, { projectId: "p1" });
    expect(r).toMatchObject({ problems: [], against: ["s4", "s1"], candidates: ["s4"] });
    expect(calls[0]!.images!.map((i) => String(i.data))).toEqual(["cand/s4-1.png", "kf/s1.png", "now"]);

    // s3 (same set) in flight with no candidate yet: not compared, said in a warning (never silently)
    const early = async () => [{ node: node("s3", { status: "queued", outputKey: null } as Partial<Node>), samePlace: true }, { node: node("s1"), samePlace: true }];
    const r2 = await setContinuityFor(d, node("s4", { status: "running" } as Partial<Node>), Buffer.from("now"), early, { projectId: "p1" });
    expect(r2!.against).toEqual(["s1"]);
    expect(r2!.warnings).toContain("set continuity: shot s3 of this set is still being made (no image yet): not compared");
  });

  it("not a shot keyframe: nothing", async () => {
    const { llm } = fakeLlm(() => ({}));
    expect(await setContinuityFor(deps(llm), node("s5", { type: "location_ref" } as Partial<Node>), Buffer.from("x"), async () => [], { projectId: "p1" })).toBeUndefined();
  });
});
