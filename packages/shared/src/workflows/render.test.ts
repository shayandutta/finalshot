import { describe, expect, it } from "vitest";
import { getWorkflow, renderRoute, renderRouteFor, type WorkflowPreset } from "./index";
import { bestOfShot } from "../clipCheck";
import { SOCIAL_MAX_SEC } from "../shotSpec";

const V = { GEMINI_BACKEND: "vertex" };
const cin = getWorkflow("cinematic"), ugc = getWorkflow("ad-ugc"), brand = getWorkflow("ad-brand"), soc = getWorkflow("social");
const withRender = (p: WorkflowPreset, r: Partial<WorkflowPreset["render"]>): WorkflowPreset => ({ ...p, render: { ...p.render, ...r } });

describe("renderRoute: env kill-switch > env override > preset > code default", () => {
  it("no Vertex backend: Veo is unavailable whatever the preset or PREMIUM_VIDEO says (as before presets)", () => {
    for (const p of [cin, ugc, brand, soc]) {
      expect(renderRoute(p, {}).veo).toBe("off");
      expect(renderRoute(p, { PREMIUM_VIDEO: "all" }).veo).toBe("off");
      expect(renderRoute(p, {}).source.veo).toBe("unavailable");
    }
  });
  it("PREMIUM_VIDEO=off is a kill-switch on every preset", () => {
    for (const p of [cin, ugc, brand, soc]) expect(renderRoute(p, { ...V, PREMIUM_VIDEO: "off" })).toMatchObject({ veo: "off", source: { veo: "env" } });
  });
  it("PREMIUM_VIDEO=all|hero and PREMIUM_HERO=1 override the preset (as before presets)", () => {
    expect(renderRoute(cin, { ...V, PREMIUM_VIDEO: "all" }).veo).toBe("all");
    expect(renderRoute(ugc, { ...V, PREMIUM_VIDEO: "hero" }).veo).toBe("hero");
    expect(renderRoute(ugc, { ...V, PREMIUM_HERO: "1" }).veo).toBe("hero");
    expect(renderRoute(ugc, { ...V, PREMIUM_VIDEO: " ALL " }).veo).toBe("all");
  });
  it("PREMIUM_VIDEO unset: the preset decides (cinematic = hero on Veo Fast, ads/social = every shot)", () => {
    expect(renderRoute(cin, V)).toMatchObject({ veo: "hero", heroTier: "fast", shotTier: "fast", source: { veo: "preset" } });
    expect(renderRoute(ugc, V)).toMatchObject({ veo: "all", heroTier: "fast" });
    expect(renderRoute(soc, V)).toMatchObject({ veo: "all" });
    expect(renderRoute(brand, V)).toMatchObject({ veo: "all", heroTier: "full", shotTier: "fast" });
    expect(renderRoute(withRender(cin, { heroEngine: undefined }), V).veo).toBe("off");
  });
  it("engine veo-full puts every non-hero shot on full Veo too (only when the preset decides)", () => {
    const p = withRender(cin, { engine: "veo-full", heroEngine: undefined });
    expect(renderRoute(p, V).shotTier).toBe("full");
    expect(renderRoute(p, { ...V, PREMIUM_VIDEO: "all" }).shotTier).toBe("fast");
  });
  it("HERO_TIER set wins; unset = the preset's (a veo-full heroEngine means at least full)", () => {
    expect(renderRoute(brand, { ...V, HERO_TIER: "fast" })).toMatchObject({ heroTier: "fast", source: { heroTier: "env" } });
    expect(renderRoute(cin, { ...V, HERO_TIER: "full1080" }).heroTier).toBe("full1080");
    expect(renderRoute(withRender(cin, { heroEngine: "veo-full", heroTier: "fast" }), V).heroTier).toBe("full");
    expect(renderRoute(cin, { ...V, HERO_TIER: "bogus" })).toMatchObject({ heroTier: "fast", source: { heroTier: "preset" } });
  });
  it("BEST_OF set wins (1 or 2); unset = the preset's", () => {
    const two = withRender(cin, { bestOf: 2 });
    expect(renderRoute(two, {}).bestOf).toBe(2);
    expect(renderRoute(two, { BEST_OF: "1" }).bestOf).toBe(1);
    expect(renderRoute(cin, { BEST_OF: "2" }).bestOf).toBe(2);
    expect(renderRoute(cin, {}).bestOf).toBe(1);
  });
  it("bridges: MORPH_BRIDGES=0 kills; PREMIUM_VIDEO=all -> Veo; MORPH_BRIDGES=1 -> Wan; else the preset (veo-flf needs Veo)", () => {
    const flf = withRender(cin, { bridges: "veo-flf" });
    expect(renderRoute(flf, { ...V, MORPH_BRIDGES: "0" }).bridges).toBeUndefined();
    expect(renderRoute(cin, { PREMIUM_VIDEO: "all" }).bridges).toBe("veo"); // as bridgeEngine before presets
    expect(renderRoute(cin, { MORPH_BRIDGES: "1" }).bridges).toBe("wan");
    expect(renderRoute(flf, V)).toMatchObject({ bridges: "veo", source: { bridges: "preset" } });
    expect(renderRoute(flf, {})).toMatchObject({ bridges: undefined, source: { bridges: "unavailable" } });
    expect(renderRoute(flf, { ...V, PREMIUM_VIDEO: "off" }).bridges).toBeUndefined();
    expect(renderRoute(withRender(cin, { bridges: "wan-flf" }), {}).bridges).toBe("wan");
    expect(renderRoute(cin, V).bridges).toBeUndefined();
  });
});

describe("renderRouteFor: old plans and resolved specs route by style + look", () => {
  it("an ad spec with the UGC look routes as ad-ugc; a calm-wide plan as cinematic", () => {
    expect(renderRouteFor({ style: "ad", look: "ugc-phone" }, V).veo).toBe("all");
    expect(renderRouteFor({ style: "calm_wide" }, V).veo).toBe("hero");
    expect(renderRouteFor(undefined, {}).veo).toBe("off");
  });
});

describe("bestOfShot follows the route", () => {
  it("BEST_OF=2 on a hero shot; never on a plain shot; the preset's bestOf when BEST_OF is unset", () => {
    expect(bestOfShot({ BEST_OF: "2" }, { hero: true })).toBe(true);
    expect(bestOfShot({ BEST_OF: "2" }, { hero: false, move: "static" })).toBe(false);
    expect(bestOfShot({}, { hero: true })).toBe(false); // every preset today: bestOf 1
    expect(bestOfShot({ BEST_OF: "2" }, undefined)).toBe(false);
  });
});

it("the social preset's literal 35 s matches SOCIAL_MAX_SEC (no value import: shotSpec imports the registry)", () => {
  expect(soc.maxSec).toBe(SOCIAL_MAX_SEC);
});
