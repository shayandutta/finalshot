import { describe, expect, it } from "vitest";
import { resolveSpec, seedanceUsd, setShotSpeech, ShotListSchema, type ShotList } from "@frameloop/shared";
import { premiumShot } from "@frameloop/providers";
import { geminiImageEstimateUsd } from "@frameloop/llm";
import { bestOfShots, falClipsUsd, lipSyncPlanUsd, GEMINI_KEYFRAME_REDRAWS, geminiImagesUsd, presetCapProblem, veoEstimate } from "./estimate";
import { computeRates, filmUsdFromRates } from "./spendRates";

/** WORKFLOWS_PLAN Phase 2: the estimate follows the same route as the worker (preset + env overrides). */
const looks = { face: "f", hair: "h", build: "b", outfit: "o", footwear: "w" };
const base = (over: Partial<ShotList> = {}): ShotList => ShotListSchema.parse({
  title: "Run", characters: [{ id: "c1", name: "Mira", description: "A woman.", appearance: looks }], subjects: [],
  locations: [{ id: "l1", name: "Lisbon street", description: "A Lisbon tram street." }],
  beats: [{ id: "b1", kind: "hook", text: "x", importance: 1 }, { id: "b2", kind: "payoff", text: "y", importance: 3 }],
  shots: [
    { id: "sh1", order: 1, beatId: "b1", characterIds: ["c1"], locationId: "l1", camera: "wide", firstFrame: "Mira walks.", action: "She walks.", durationSec: 5 },
    { id: "sh2", order: 2, beatId: "b2", characterIds: ["c1"], locationId: "l1", camera: "close", facing: "side", firstFrame: "Mira smiles.", action: "She smiles.", durationSec: 5 },
  ],
  ...over,
});
const V = { GEMINI_BACKEND: "vertex" };

describe("veoEstimate follows the preset when PREMIUM_VIDEO is unset", () => {
  it("no Vertex: nothing on Veo (as before presets)", () => {
    expect(veoEstimate(base(), {})).toBeUndefined();
    expect(veoEstimate(base({ style: "ad", adLook: "ugc-phone" }), { PREMIUM_VIDEO: "all" })).toBeUndefined();
  });
  it("cinematic: the hero close-up only, at Veo Fast", () => {
    const v = veoEstimate(base(), V)!;
    expect(v.shots).toBeInstanceOf(Set);
    expect([...(v.shots as Set<string>)]).toEqual(["sh2"]);
    expect(v.usdPerSec).toBeCloseTo(0.08, 6);
    expect(v.hero).toBeUndefined();
  });
  it("ad-ugc: every shot; ad-brand: every shot + the hero at full Veo", () => {
    expect(veoEstimate(base({ style: "ad", adLook: "ugc-phone" }), V)!.shots).toBe("all");
    const b = veoEstimate(base({ style: "ad", adLook: "brand-overcast" }), V)!;
    expect(b.shots).toBe("all");
    expect(b.hero?.usdPerSec).toBeCloseTo(0.2, 6);
  });
  it("PREMIUM_VIDEO=off is a kill-switch; =hero overrides an ad preset", () => {
    expect(veoEstimate(base({ style: "ad", adLook: "ugc-phone" }), { ...V, PREMIUM_VIDEO: "off" })).toBeUndefined();
    expect(veoEstimate(base({ style: "ad", adLook: "ugc-phone" }), { ...V, PREMIUM_VIDEO: "hero" })!.shots).toBeInstanceOf(Set);
  });
});

describe("bestOfShots follows the route (BEST_OF wins; else the preset)", () => {
  it("BEST_OF=2 doubles the hero; unset = every preset's 1 take", () => {
    expect([...bestOfShots(base(), { BEST_OF: "2" })]).toEqual(["sh2"]);
    expect(bestOfShots(base(), {}).size).toBe(0);
  });
});

describe("fix: Gemini keyframes are priced as Gemini, not klein", () => {
  it("KEYFRAME_ENGINE=gemini on Vertex: every portrait, plate and keyframe at the Gemini token estimate x the redraw factor", () => {
    const p = base();
    const refs = 2 * geminiImageEstimateUsd("gemini-3-pro-image", 0, "2K");
    const shots = 2 * geminiImageEstimateUsd("gemini-3-pro-image", 2, "2K");
    expect(geminiImagesUsd(p, { ...V, KEYFRAME_ENGINE: "gemini" })).toBeCloseTo((refs + shots) * GEMINI_KEYFRAME_REDRAWS, 4);
    expect(geminiImagesUsd(p, { KEYFRAME_ENGINE: "gemini" })).toBeUndefined(); // no Vertex = klein
    expect(geminiImagesUsd(p, V)).toBeUndefined();
  });
  it("one Gemini keyframe costs ~20x a klein one: the film estimate now shows it", () => {
    const r = computeRates([], { images: [], clips: [] });
    const p = base();
    const klein = filmUsdFromRates(p, r);
    const gem = filmUsdFromRates(p, r, undefined, undefined, undefined, geminiImagesUsd(p, { ...V, KEYFRAME_ENGINE: "gemini" }));
    expect(gem - klein).toBeGreaterThan(0.5);
  });
});

describe("presetCapProblem (refuse above the preset's cap)", () => {
  it("free or within the cap: fine; above: a plain message with both numbers", () => {
    expect(presetCapProblem(base(), 30, { usd: 100, free: true })).toBeUndefined();
    expect(presetCapProblem(base(), 30, { usd: 0, free: false })).toBeUndefined();
    expect(presetCapProblem(base(), 30, { usd: 4.4, free: false })).toBeUndefined();
    expect(presetCapProblem(base(), 30, { usd: 4.6, free: false })).toMatch(/~\$4\.60, above its \$4\.50 cap for 30 s/);
  });
  it("the cap scales with the length: a 60 s cinematic film may cost twice a 30 s one", () => {
    expect(presetCapProblem(base(), 60, { usd: 8.9, free: false })).toBeUndefined();
    expect(presetCapProblem(base(), 60, { usd: 9.1, free: false })).toMatch(/\$9\.00 cap/);
  });
  it("each preset uses its own cap (an ad is allowed more than a film)", () => {
    expect(presetCapProblem(base({ style: "ad", adLook: "ugc-phone" }), 30, { usd: 6.5, free: false })).toBeUndefined();
    expect(presetCapProblem(base(), 30, { usd: 6.5, free: false })).toBeDefined();
  });
});

describe("Phase 6: realism judge calls in the estimate", () => {
  it("the transition film's Tokyo shots count their checks; other presets count none", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { realismJudgeCalls, REALISM_TRIES } = await import("./estimate");
    const tokyo = ShotListSchema.parse(JSON.parse(readFileSync(join(__dirname, "../../../../fixtures/llm/shotlist/transition-tokyo.json"), "utf8")));
    // room shots (interior, 1 person): 0; Tokyo crossing (crowd, outdoor, pack): 3 checks x 4 shots
    expect(realismJudgeCalls({ ...tokyo, style: "transition" })).toBe(12 * REALISM_TRIES);
    expect(realismJudgeCalls({ ...tokyo, style: "default" })).toBe(0);
  });
});

/** Seedance picked in free mode: every shot at the picked model, 4 s minimum, Fast at 480p. */
describe("falClipsUsd", () => {
  it("prices each shot on Seedance (720p standard, 480p fast)", () => {
    const plan = base();
    // 2 shots x 5 s at 1280x720: 1280*720*5*24/1024/1000 = 108 ktok x $0.014 = $1.512 each
    expect(falClipsUsd(plan, "16:9", "bytedance/seedance-2.0/image-to-video")).toBeCloseTo(3.024, 3);
    expect(falClipsUsd(plan, "16:9", "bytedance/seedance-2.0/fast/image-to-video")).toBeLessThan(1.1);
    const short = base({ shots: base().shots.map((s) => ({ ...s, durationSec: 2 })) });
    expect(falClipsUsd(short, "16:9", "bytedance/seedance-2.0/image-to-video")).toBeCloseTo(3.024 * 4 / 5, 3); // billed 4 s
  });
});

describe("falClipsUsd: the user's reference video (GAPS #1)", () => {
  it("bills the reference seconds on Seedance reference-to-video only", () => {
    const refVideo = { assetId: "v1", role: "motion" as const, segments: [{ shotId: "sh1", inSec: 0, outSec: 3 }] };
    const r2v = "bytedance/seedance-2.0/reference-to-video";
    const plain = falClipsUsd(base(), "16:9", r2v);
    const withRef = falClipsUsd(base({ refVideo }), "16:9", r2v);
    // sh1 = 1280x720 x (5 + 3) s at the video-ref rate; sh2 unchanged
    expect(withRef).toBeCloseTo(plain / 2 + seedanceUsd(r2v, 1280, 720, 5, { inputVideoSec: 3 }), 4);
    expect(falClipsUsd(base({ refVideo }), "16:9", "bytedance/seedance-2.0/image-to-video")).toBeCloseTo(falClipsUsd(base(), "16:9", "bytedance/seedance-2.0/image-to-video"), 6);
  });
});

describe("falClipsUsd: best value (fal:mix)", () => {
  it("prices the hero on Seedance and the rest on Kling 3", () => {
    const plan = base();
    // which shot is the hero comes from resolveSpec (the plan's payoff close-up); 1 hero x $1.512 + 1 Kling 5 s x $0.56
    const usd = falClipsUsd(plan, "16:9", "mix");
    expect([round(1.512 + 0.56), round(0.56 * 2)]).toContain(round(usd));
  });
  it("Leftovers L1 (Shayan 2026-11-26): a shot with a planned impossible element (spec.surreal) is priced on Seedance like the worker routes it", () => {
    const surreal = base({ shots: base().shots.map((s, i) => (i === 0 ? { ...s, spec: { surreal: [{ element: "a humpback whale", behaviour: "floats slowly above the tram" }] } } : s)) });
    expect(premiumShot({ spec: resolveSpec(surreal, surreal.shots[0]!) })).toBe(true);
    const plainSh1 = premiumShot({ spec: resolveSpec(base(), base().shots[0]!) });
    expect(plainSh1).toBe(false);
    // sh1 moves from Kling 5 s ($0.56) to Seedance 720p 5 s ($1.512)
    expect(falClipsUsd(surreal, "16:9", "mix") - falClipsUsd(base(), "16:9", "mix")).toBeCloseTo(1.512 - 0.56, 2);
  });
});
const round = (n: number) => Math.round(n * 100) / 100;

/** Gap #10: with MULTI_SHOT=1 a group of continuing shots in one place is priced as ONE call; off = unchanged. */
describe("falClipsUsd: multi-shot groups (MULTI_SHOT=1)", () => {
  const SEED = "bytedance/seedance-2.0/image-to-video";
  const KLING = "fal-ai/kling-video/v3/pro/image-to-video";
  const cont = (d: number) => base({ shots: base().shots.map((s, i) => ({ ...s, durationSec: d, continues: i === 1 })) });
  it("off (default): byte-identical to per-shot pricing, MULTI_SHOT unset or 0", () => {
    const p = cont(2);
    const per = falClipsUsd(p, "16:9", SEED, {});
    expect(per).toBeCloseTo(2 * seedanceUsd(SEED, 1280, 720, 4), 6); // 4 s minimum per clip
    expect(falClipsUsd(p, "16:9", SEED, { MULTI_SHOT: "0" })).toBe(per);
    expect(falClipsUsd(p, "16:9", "mix", {})).toBe(falClipsUsd(p, "16:9", "mix", { MULTI_SHOT: "0" }));
  });
  it("on: one call for the group (2 x 2 s on Seedance = one 4 s clip, not two 4 s minimums)", () => {
    expect(falClipsUsd(cont(2), "16:9", SEED, { MULTI_SHOT: "1" })).toBeCloseTo(seedanceUsd(SEED, 1280, 720, 4), 6);
    expect(falClipsUsd(cont(5), "16:9", KLING, { MULTI_SHOT: "1" })).toBeCloseTo(10 * 0.112, 6);
  });
  it("on: shots that are not grouped (no continues, a speaking shot, Kling 2.6) keep per-shot prices", () => {
    expect(falClipsUsd(base(), "16:9", SEED, { MULTI_SHOT: "1" })).toBe(falClipsUsd(base(), "16:9", SEED, {}));
    const speaking = setShotSpeech(cont(2), "sh2", { assetId: "a1", inSec: 0, outSec: 1.5 });
    expect(falClipsUsd(speaking, "16:9", SEED, { MULTI_SHOT: "1" })).toBe(falClipsUsd(speaking, "16:9", SEED, {}));
    const k26 = "fal-ai/kling-video/v2.6/pro/image-to-video";
    expect(falClipsUsd(cont(5), "16:9", k26, { MULTI_SHOT: "1" })).toBe(falClipsUsd(cont(5), "16:9", k26, {}));
  });
});

/** Lip-sync stream: every speaking shot adds its lip sync (Kling, 5 s blocks) to the film's estimate, with FAL_KEY. */
describe("lipSyncPlanUsd", () => {
  it("one speaking 5 s shot = $0.07; a 7 s one = $0.14; none without FAL_KEY", () => {
    const plan = setShotSpeech(base(), "sh2", { assetId: "a1", inSec: 0, outSec: 3 });
    expect(lipSyncPlanUsd(plan, { FAL_KEY: "k" })).toBeCloseTo(0.07, 4);
    expect(lipSyncPlanUsd(plan, {})).toBe(0);
    const long = setShotSpeech(base(), "sh1", { assetId: "a1", inSec: 0, outSec: 6.5 });
    expect(lipSyncPlanUsd(long, { FAL_KEY: "k" })).toBeCloseTo(0.14, 4);
    expect(lipSyncPlanUsd(base(), { FAL_KEY: "k" })).toBe(0);
  });
});

