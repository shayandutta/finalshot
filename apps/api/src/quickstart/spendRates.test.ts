import { describe, expect, it } from "vitest";
import { computeRates, DEFAULT_RATES, filmUsdFromRates, JUDGE_CALLS_PER_SHOT, type LedgerLine } from "./spendRates";

const L = (time: string, app: string, item: string, jobUsd: number | null, guardUsd: number | null = null): LedgerLine => ({ time, app, item, jobUsd, guardUsd });
const plan = (shots: number, refs = 2) => ({ shots: Array.from({ length: shots }, () => ({})), characters: Array.from({ length: refs - 1 }, () => ({})), locations: [{}], subjects: [] }) as never;

describe("film estimate from real ledger averages (Shayan 2026-11-23)", () => {
  it("no data: every rate falls back to its constant and says so", () => {
    const r = computeRates([], { images: [], clips: [] });
    expect(r).toMatchObject({ ...DEFAULT_RATES });
    expect(Object.values(r.basis).every((b) => b === "default")).toBe(true);
    // 6 shots, 2 refs: plan + 8 images + 1 cold + 5 warm + judge
    const want = 0.05 + 8 * 0.006 + 0.45 + 5 * 0.154 + (6 * JUDGE_CALLS_PER_SHOT + 2) * 0.002;
    expect(filmUsdFromRates(plan(6), r)).toBeCloseTo(want, 4);
    expect(filmUsdFromRates(plan(6), r)).toBeGreaterThan(1.05); // the old estimate was too low
  });
  it("ledger: judge calls = Vertex continuity lines; plans = planner calls grouped by 15 min gaps; guard factor from video lines", () => {
    const lines = [
      L("2026-11-22T10:00:00Z", "vertex", "continuity (gemini-3.5-flash, 1 in / 1 out tokens)", 0.004),
      L("2026-11-22T10:01:00Z", "vertex", "continuity (gemini-3.5-flash)", 0.002),
      L("2026-11-22T10:02:00Z", "vertex", "shotlist (gemini-3.5-flash)", 0.03),
      L("2026-11-22T10:05:00Z", "anthropic", "shotlist (claude-sonnet-5-5)", 0.02),
      L("2026-11-22T12:00:00Z", "vertex", "story (gemini-3.5-flash)", 0.01),
      L("2026-11-22T12:00:00Z", "frameloop-video", "film", 0.6, 0.9),
      L("2026-11-22T13:00:00Z", "frameloop-video", "film 2", 0.4, 0.6),
      L("2026-11-22T13:00:00Z", "frameloop-video", "deploy", null, 0.03),
    ];
    const t = (m: number) => new Date(Date.UTC(2026, 10, 22, 10, m));
    const r = computeRates(lines, { images: [0.01, 0.02], clips: [{ projectId: "a", usd: 0.4, finishedAt: t(1) }, { projectId: "a", usd: 0.1, finishedAt: t(2) }, { projectId: "a", usd: 0.2, finishedAt: t(3) }, { projectId: "b", usd: 0.6, finishedAt: t(4) }] });
    expect(r.judgeCallUsd).toBeCloseTo(0.003, 6);
    expect(r.planUsd).toBeCloseTo((0.05 + 0.01) / 2, 6);
    expect(r.guardFactor).toBeCloseTo(1.5, 6);
    expect(r.keyframeUsd).toBeCloseTo(0.015 * 1.5, 6); // medians
    expect(r.clipColdUsd).toBeCloseTo(0.5 * 1.5, 6);
    expect(r.clipWarmUsd).toBeCloseTo(0.15 * 1.5, 6);
    expect(r.basis).toEqual({ guard: "ledger", judge: "ledger", plan: "ledger", keyframe: "jobs", clipCold: "jobs", clipWarm: "jobs" });
    expect(r.samples).toMatchObject({ judge: 2, plan: 2, clipCold: 2, clipWarm: 2 });
  });
  it("A1 Veo: Veo shots are priced as Veo seconds x Veo price (4/6/8 s clips); no Wan cold start when all are on Veo", () => {
    const r = computeRates([], { images: [], clips: [] });
    const p = { shots: [{ id: "s1", durationSec: 5 }, { id: "s2", durationSec: 3 }, { id: "s3", durationSec: 7 }], characters: [], locations: [{}], subjects: [] } as never;
    const dur = (s: number) => [4, 6, 8].find((d) => d >= s) ?? 8;
    const base = filmUsdFromRates(p, r) - (r.clipColdUsd + 2 * r.clipWarmUsd);
    expect(filmUsdFromRates(p, r, { shots: "all", usdPerSec: 0.08, durationSec: dur })).toBeCloseTo(base + (6 + 4 + 8) * 0.08, 4);
    expect(filmUsdFromRates(p, r, { shots: new Set(["s1"]), usdPerSec: 0.08, durationSec: dur })).toBeCloseTo(base + 6 * 0.08 + r.clipColdUsd + r.clipWarmUsd, 4);
  });
  it("B4 best-of-2: an extra take costs one more clip on its route + one more clip judge call", () => {
    const r = computeRates([], { images: [], clips: [] });
    const p = { shots: [{ id: "s1", durationSec: 5 }, { id: "s2", durationSec: 3 }], characters: [], locations: [{}], subjects: [] } as never;
    const dur = (s: number) => [4, 6, 8].find((d) => d >= s) ?? 8;
    expect(filmUsdFromRates(p, r, undefined, new Set(["s1"]))).toBeCloseTo(filmUsdFromRates(p, r) + r.clipWarmUsd + r.judgeCallUsd, 6);
    const veo = { shots: new Set(["s1"]), usdPerSec: 0.08, durationSec: dur };
    expect(filmUsdFromRates(p, r, veo, new Set(["s1"]))).toBeCloseTo(filmUsdFromRates(p, r, veo) + 6 * 0.08 + r.judgeCallUsd, 6);
    expect(filmUsdFromRates(p, r, undefined, new Set())).toBeCloseTo(filmUsdFromRates(p, r), 6);
  });
  it("B5 hero tier: the hero close-up is priced at the tier's $/s, the rest at Fast", () => {
    const r = computeRates([], { images: [], clips: [] });
    const p = { shots: [{ id: "s1", durationSec: 5 }, { id: "s2", durationSec: 3 }], characters: [], locations: [{}], subjects: [] } as never;
    const dur = (s: number) => [4, 6, 8].find((d) => d >= s) ?? 8;
    const fast = filmUsdFromRates(p, r, { shots: "all", usdPerSec: 0.08, durationSec: dur });
    expect(filmUsdFromRates(p, r, { shots: "all", usdPerSec: 0.08, durationSec: dur, hero: { ids: new Set(["s1"]), usdPerSec: 0.2 } })).toBeCloseTo(fast + 6 * (0.2 - 0.08), 6);
  });
});


describe("portal film item 3: bridge clips in the estimate", () => {
  it("a Veo bridge adds its Veo $, a Wan FLF bridge one warm clip; the env decides (same as the graph)", async () => {
    const { bridgeEstimate } = await import("./estimate");
    const { ShotListSchema } = await import("@frameloop/shared");
    const looks = { face: "f", hair: "h", build: "b", outfit: "o", footwear: "w" };
    const p = ShotListSchema.parse({
      title: "Doors", characters: [{ id: "c1", name: "Mira", description: "A woman.", appearance: looks }], subjects: [],
      locations: [{ id: "l1", name: "Salt Flat", description: "A salt flat." }, { id: "l2", name: "Snow Forest", description: "A snowy forest." }],
      shots: [
        { id: "sh1", order: 1, characterIds: ["c1"], locationId: "l1", camera: "wide", firstFrame: "Mira stands.", action: "She stands.", spec: { transitionOut: "world_swap", move: "static" } },
        { id: "sh2", order: 2, characterIds: ["c1"], locationId: "l2", camera: "wide", firstFrame: "Mira in snow.", action: "Snow falls." },
      ],
    });
    expect(bridgeEstimate(p, {})).toBeUndefined();
    expect(bridgeEstimate(p, { MORPH_BRIDGES: "1" })).toEqual({ veoUsd: 0, wanClips: 1 });
    expect(bridgeEstimate(p, { PREMIUM_VIDEO: "all" })!.veoUsd).toBeCloseTo(0.32, 6); // 3 s -> a 4 s Veo 3.1 Fast clip x $0.08/s
    const r = computeRates([], { images: [], clips: [] });
    expect(filmUsdFromRates(plan(2), r, undefined, undefined, { veoUsd: 0.32, wanClips: 0 }) - filmUsdFromRates(plan(2), r)).toBeCloseTo(0.32, 6);
    expect(filmUsdFromRates(plan(2), r, undefined, undefined, { veoUsd: 0, wanClips: 1 }) - filmUsdFromRates(plan(2), r)).toBeCloseTo(r.clipWarmUsd, 6);
  });
});
