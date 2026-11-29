import { describe, expect, it } from "vitest";
import { FAL_H3_ID, FAL_MIX_ID, FalH3Adapter, H3Adapter, H3_MAX_R2V_MODEL, H3_TURBO_I2V_MODEL } from "@frameloop/providers";
import { h3RefTokens, h3Usd, ShotListSchema } from "@frameloop/shared";
import { falClipsUsd } from "./estimate";
import { refMediaParam, userRefsParam } from "./quickstart.service";

/**
 * H3 route (Shayan 2026-11-29, docs/H3_ROUTE.md): under "cheapest" (fal:h3) a shot with the user's references (photo /
 * Library actor / product / place photo / motion video) gets params.userRefs (-> H3 Max reference-to-video); a
 * prompt-only shot gets none (-> H3 Max Turbo image-to-video). The plan estimate prices each shot on its side, the same
 * pick as the worker's router. Pure, no DB, $0 (fakes only: no adapter here ever submits).
 */
const looks = { face: "f", hair: "h", build: "b", outfit: "o", footwear: "w" };
const plan = (opts: { photo?: boolean; refVideo?: boolean } = {}) => ShotListSchema.parse({
  title: "Bottle", characters: [{ id: "c1", name: "Mira", description: "A fictional runner.", appearance: looks }], subjects: [],
  locations: [{ id: "l1", name: "Track", description: "A running track." }],
  beats: [{ id: "b1", kind: "hook", text: "x", importance: 1 }],
  shots: [
    { id: "sh1", order: 1, beatId: "b1", characterIds: ["c1"], locationId: "l1", camera: "medium", firstFrame: "Mira at the line.", action: "Mira starts to run.", durationSec: 5 },
    { id: "sh2", order: 2, beatId: "b1", characterIds: [], locationId: "l1", camera: "wide", firstFrame: "The empty track.", action: "Wind moves the flags.", durationSec: 4 },
  ],
  specVersion: 2,
  references: opts.photo ? [{ assetId: "a1", assetKey: "uploads/a1.png", role: "character", targetId: "c1", name: "Mira", handle: "mira" }] : [],
  ...(opts.refVideo ? { refVideo: { assetId: "vid-1", role: "motion", segments: [{ shotId: "sh1", inSec: 1, outSec: 4 }, { shotId: "sh2", inSec: 4, outSec: 7 }] } } : {}),
});

describe("fal:h3: shots with the user's references -> H3 Max r2v, the rest -> H3 Max Turbo i2v", () => {
  it("graph: userRefs only on fal:h3 nodes whose shot carries a reference; no key anywhere else (hash unchanged)", () => {
    const p = plan({ photo: true });
    expect(userRefsParam(p, p.shots[0]!, FAL_H3_ID)).toEqual({ userRefs: ["person"] });
    expect(userRefsParam(p, p.shots[1]!, FAL_H3_ID)).toEqual({}); // Mira is not in the wide shot
    expect(userRefsParam(p, p.shots[0]!, FAL_MIX_ID)).toEqual({});
    expect(userRefsParam(p, p.shots[0]!, "modal:wan22")).toEqual({});
    const none = plan();
    expect(userRefsParam(none, none.shots[0]!, FAL_H3_ID)).toEqual({});
  });

  it("graph: a motion video segment is a reference on fal:h3 (sent as reference_video_urls); fal:mix unchanged", () => {
    const p = plan({ refVideo: true });
    expect(refMediaParam(p, p.shots[1]!, FAL_H3_ID)).toEqual({ videos: [{ assetId: "vid-1", role: "motion", inSec: 4, outSec: 7 }] });
    expect(userRefsParam(p, p.shots[1]!, FAL_H3_ID)).toEqual({ userRefs: ["video"] });
    expect(refMediaParam(p, p.shots[1]!, FAL_MIX_ID)).toBeUndefined(); // not a premium shot: as before
  });

  it("the worker's router picks the same side from those params", () => {
    const fakeAuth = { key: "test-key", fetchFn: (async () => { throw new Error("no network in this test"); }) as unknown as typeof fetch };
    const router = new FalH3Adapter(new H3Adapter(H3_MAX_R2V_MODEL, fakeAuth), new H3Adapter(H3_TURBO_I2V_MODEL, fakeAuth));
    const p = plan({ photo: true });
    expect(router.pick({ params: userRefsParam(p, p.shots[0]!, FAL_H3_ID) }).model).toBe(H3_MAX_R2V_MODEL);
    expect(router.pick({ params: userRefsParam(p, p.shots[1]!, FAL_H3_ID) }).model).toBe(H3_TURBO_I2V_MODEL);
  });

  it("estimate: a prompt-only film is all Turbo ($0.04/s at 768P); a referenced shot is Max r2v ($0.08/s + tokens past 4,096)", () => {
    expect(falClipsUsd(plan(), "16:9", "h3", {})).toBeCloseTo(0.2 + 0.16, 4);
    const tokens = h3RefTokens({ images: 1, startFrame: true, aspect: "16:9" });
    expect(tokens).toBeLessThan(4096);
    expect(falClipsUsd(plan({ photo: true }), "16:9", "h3", {})).toBeCloseTo(h3Usd(H3_MAX_R2V_MODEL, "768P", 5, tokens) + 0.16, 4);
    // a 3 s motion video adds ~3 canvases of tokens (NOT MEASURED assumption, errs high): past the included 4,096
    const withVideo = falClipsUsd(plan({ refVideo: true }), "16:9", "h3", {});
    expect(withVideo).toBeGreaterThan(0.4 + 0.32 - 1e-9);
    // MULTI_SHOT=1 never groups H3 shots (no multi-shot input in our code)
    expect(falClipsUsd(plan(), "16:9", "h3", { MULTI_SHOT: "1" })).toBeCloseTo(0.36, 4);
  });
});
