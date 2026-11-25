import { describe, expect, it } from "vitest";
import { premiumVideoRoute, veoAdapterFromEnv, veoScopeForJob } from "./veoAdapter";

/** WORKFLOWS_PLAN Phase 2: the Veo scope and tier per job, from the shot's workflow preset + the env overrides. */
const V = { GEMINI_BACKEND: "vertex" };
const shot = (s: Record<string, unknown>) => ({ type: "shot_video", params: { spec: s } });

describe("veoScopeForJob", () => {
  it("no adapter, or not a shot video: no Veo", () => {
    expect(veoScopeForJob(shot({ style: "ad", look: "ugc-phone" }), [], false, V)).toEqual({ scope: undefined, veoBridges: false });
    expect(veoScopeForJob({ type: "shot_keyframe", params: {} }, [], true, V).scope).toBeUndefined();
  });
  it("PREMIUM_VIDEO unset: the preset decides (cinematic = the hero, an ad = every shot); the env wins when set", () => {
    expect(veoScopeForJob(shot({ style: "default", hero: true }), [], true, V).scope).toBe("hero");
    expect(veoScopeForJob(shot({ style: "ad", look: "ugc-phone" }), [], true, V).scope).toBe("all");
    expect(veoScopeForJob(shot({ style: "ad", look: "ugc-phone" }), [], true, { ...V, PREMIUM_VIDEO: "hero" }).scope).toBe("hero");
    expect(veoScopeForJob(shot({ style: "ad", look: "ugc-phone" }), [], true, { ...V, PREMIUM_VIDEO: "off" }).scope).toBeUndefined();
    expect(veoScopeForJob(shot({ style: "ad" }), [], true, {}).scope).toBeUndefined(); // no Vertex
  });
  it("a bridge routes by the next shot's keyframe spec (its shot_keyframe parent)", () => {
    const bridge = { type: "shot_video", params: { bridge: { from: "s1", to: "s2" } } };
    const parents = [{ type: "shot_video", params: {} }, { type: "shot_keyframe", params: { spec: { style: "ad", look: "brand-overcast" } } }];
    expect(veoScopeForJob(bridge, parents, true, V)).toEqual({ scope: "all", veoBridges: false });
    expect(veoScopeForJob(bridge, parents, true, { ...V, PREMIUM_VIDEO: "all" })).toEqual({ scope: "all", veoBridges: true });
  });
});

describe("premiumVideoRoute with veoBridges", () => {
  const b = { node: { type: "shot_video", modelId: "modal:wan22", params: { bridge: { from: "a", to: "b" } } } };
  it("a bridge goes to Veo with veoBridges even when the shot scope is the hero only, or none", () => {
    expect(premiumVideoRoute(b, "hero").route).toBe("wan");
    expect(premiumVideoRoute(b, "hero", { veoBridges: true }).route).toBe("veo");
    expect(premiumVideoRoute(b, undefined, { veoBridges: true }).route).toBe("veo");
  });
  it("the bridge flag never pulls a plain non-hero shot onto Veo", () => {
    expect(premiumVideoRoute({ node: { type: "shot_video", modelId: "modal:wan22", params: { spec: { hero: false } } } }, "hero", { veoBridges: true }).route).toBe("wan");
  });
});

describe("the adapter's per-clip tier follows the route", () => {
  const inp = (spec: Record<string, unknown>) => ({ prompt: "x", refImages: [], width: 1280, height: 720, durationSec: 5, seed: 1, params: { spec } }) as never;
  it("ad-brand: hero full, other shots fast; cinematic hero fast; HERO_TIER wins", () => {
    const a = veoAdapterFromEnv({ ...V, GOOGLE_CLOUD_PROJECT: "p", HOME: "/nonexistent" })!;
    expect(a.tierFor(inp({ style: "ad", look: "brand-overcast", hero: true }))).toBe("full");
    expect(a.tierFor(inp({ style: "ad", look: "brand-overcast", hero: false }))).toBe("fast");
    expect(a.tierFor(inp({ style: "default", hero: true }))).toBe("fast");
    const b = veoAdapterFromEnv({ ...V, GOOGLE_CLOUD_PROJECT: "p", HOME: "/nonexistent", HERO_TIER: "full1080" })!;
    expect(b.tierFor(inp({ style: "default", hero: true }))).toBe("full1080");
  });
});
