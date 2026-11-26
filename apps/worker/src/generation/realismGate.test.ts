import { describe, expect, it } from "vitest";
import { LlmClient, QuotaExceededError, type LlmTransport } from "@frameloop/llm";
import { TOKYO } from "@frameloop/shared";
import { checkRealism, runRealismCheck, unreadableProblem } from "./realismGate";
import { isSoftProblem } from "./keyframeGate";

/** A fake judge: replies by purpose (recorded replies; no model call, $0). */
function judge(replies: Record<string, string | Error>): { llm: LlmClient; calls: { purpose: string; images: number }[] } {
  const calls: { purpose: string; images: number }[] = [];
  const t: LlmTransport = {
    name: "fake",
    complete: async (req) => {
      calls.push({ purpose: req.purpose, images: req.images?.length ?? 0 });
      const r = replies[req.purpose];
      if (r instanceof Error) throw r;
      return { text: r ?? "{}", inputTokens: 0, outputTokens: 0, model: "fake-judge" };
    },
  };
  return { llm: new LlmClient(t), calls };
}
const frame = Buffer.from("png");
const GOOD = {
  crowd_check: JSON.stringify({ people: 150, mergedBodies: 0, extraLimbs: 0, smearedFaces: 0, clones: 0, intersecting: 0 }),
  traffic_check: JSON.stringify({ roadVisible: true, movingVehicles: 5, drivingSide: "left", vehicles: ["boxy taxi with a roof lamp"] }),
  signage_check: JSON.stringify({ signs: [{ text: "ラーメン", script: "japanese", nearCamera: false, readsAsWords: true, brand: null }] }),
};

describe("realism gate (fake judge)", () => {
  it("a good Tokyo frame passes all three; each read sees only the frame (blind: no plan, no reference)", async () => {
    const { llm, calls } = judge(GOOD);
    const r = await checkRealism(llm, ["crowdSanity", "trafficSide", "signageText"], { frame, pack: TOKYO });
    expect(r.flatMap((x) => x.problems)).toEqual([]);
    expect(calls.map((c) => c.purpose).sort()).toEqual(["crowd_check", "signage_check", "traffic_check"]);
    expect(calls.every((c) => c.images === 1)).toBe(true);
  });
  it("each failure kind: merged bodies (hard), right-hand traffic (hard), a brand (soft)", async () => {
    const { llm } = judge({
      crowd_check: JSON.stringify({ people: 80, mergedBodies: 1, extraLimbs: 0, smearedFaces: 0, clones: 0, intersecting: 0 }),
      traffic_check: JSON.stringify({ roadVisible: true, movingVehicles: 4, drivingSide: "right", vehicles: [] }),
      signage_check: JSON.stringify({ signs: [{ text: "STARBUCKS", script: "latin", nearCamera: true, readsAsWords: true, brand: "Starbucks" }] }),
    });
    const r = await checkRealism(llm, ["crowdSanity", "trafficSide", "signageText"], { frame, pack: TOKYO });
    const [c, t, s] = r.map((x) => x.problems);
    expect(c![0]).toMatch(/merged body/);
    expect(isSoftProblem(c![0]!)).toBe(false);
    expect(t![0]).toMatch(/keeps to the LEFT/);
    expect(isSoftProblem(t![0]!)).toBe(false);
    expect(s![0]).toMatch(/real brand/);
    expect(isSoftProblem(s![0]!)).toBe(true);
  });
  it("a malformed reply never crashes: a soft problem, marked unreadable", async () => {
    const { llm } = judge({ ...GOOD, crowd_check: "the crowd looks fine to me" });
    const r = await runRealismCheck(llm, "crowdSanity", { frame });
    expect(r.unreadable).toBe(true);
    expect(r.problems).toEqual([unreadableProblem("crowdSanity")]);
    expect(isSoftProblem(r.problems[0]!)).toBe(true);
    for (const c of ["trafficSide", "signageText"] as const) expect(isSoftProblem(unreadableProblem(c))).toBe(true);
  });
  it("a reply with the wrong shape (a missing field) is also soft, never a crash", async () => {
    const { llm } = judge({ traffic_check: JSON.stringify({ roadVisible: true }) });
    const r = await runRealismCheck(llm, "trafficSide", { frame, pack: TOKYO });
    expect(r.unreadable).toBe(true);
  });
  it("a quota error passes through (the job waits for quota; it never fails or soft-passes)", async () => {
    const { llm } = judge({ ...GOOD, signage_check: new QuotaExceededError("daily quota", 60_000) });
    await expect(runRealismCheck(llm, "signageText", { frame, pack: TOKYO })).rejects.toBeInstanceOf(QuotaExceededError);
  });
  it("traffic without a pack: read but never judged (no rules to judge by)", async () => {
    const { llm } = judge({ traffic_check: JSON.stringify({ roadVisible: true, movingVehicles: 3, drivingSide: "right", vehicles: [] }) });
    expect((await runRealismCheck(llm, "trafficSide", { frame })).problems).toEqual([]);
  });
});

describe("gap #17: planned surreal elements in the realism reads", () => {
  it("planned copies of her are not clones; the read is kept as the judge gave it, the forgiven part recorded", async () => {
    const { llm } = judge({ ...GOOD, crowd_check: JSON.stringify({ people: 40, mergedBodies: 0, extraLimbs: 0, smearedFaces: 0, clones: 1, intersecting: 0 }) });
    const surreal = [{ element: "three copies of Mira", behaviour: "walk beside her, identical copies" }];
    const [crowd] = await checkRealism(llm, ["crowdSanity"], { frame, pack: TOKYO, surreal });
    expect(crowd!.problems).toEqual([]);
    expect(crowd!.planned).toEqual(["clones 1: planned surreal element (three copies of Mira: walk beside her, identical copies)"]);
    expect((crowd!.reading as { clones: number }).clones).toBe(1);
    const [plain] = await checkRealism(llm, ["crowdSanity"], { frame, pack: TOKYO });
    expect(plain!.problems.join(" ")).toMatch(/same person appears more than once/);
    expect(plain!.planned).toBeUndefined();
  });
  it("a planned flying taxi is not right-hand traffic", async () => {
    const { llm } = judge({ ...GOOD, traffic_check: JSON.stringify({ roadVisible: true, movingVehicles: 1, drivingSide: "right", vehicles: ["a taxi flying over the street"] }) });
    const [t] = await checkRealism(llm, ["trafficSide"], { frame, pack: TOKYO, surreal: [{ element: "a boxy taxi", behaviour: "flies over the street" }] });
    expect(t!.problems).toEqual([]);
    expect(t!.planned).toEqual([`vehicle "a taxi flying over the street": planned surreal element`]);
  });
});
