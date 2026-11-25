import { describe, expect, it } from "vitest";
import { LOOK_PRESETS } from "../shortPrompt";
import { PLAN_STYLES } from "../shotSpec";
import { AD_LOOKS } from "../adMode";
import { capFor, checksFor, getWorkflow, isWorkflowId, listWorkflows, planStyleFor, plannerBlocksFor, workflowFor, workflowLook, workflowPresetFor, WORKFLOWS } from "./index";

describe("old sessions and plans map onto a preset (style + adLook only)", () => {
  it.each([
    [{}, "cinematic"],
    [{ style: "default" }, "cinematic"],
    [{ style: "calm_wide" }, "cinematic"],
    [{ style: "social" }, "social"],
    [{ style: "ad" }, "ad-brand"],
    [{ style: "ad", adLook: "ugc-phone" }, "ad-ugc"],
    [{ style: "ad", adLook: "brand-overcast" }, "ad-brand"],
    [{ style: "ad", adLook: "brand-teal-orange" }, "ad-brand"],
    [{ style: "ad", adLook: "brand-practical-dusk" }, "ad-brand"],
    [{ style: "ad", look: "ugc-phone" }, "ad-ugc"], // a resolved spec (the worker only sees spec.style + spec.look)
    [{ style: "something-new" }, "cinematic"],
  ] as const)("%j -> %s", (sel, id) => expect(workflowFor(sel)).toBe(id));
  it("null / undefined -> cinematic", () => {
    expect(workflowFor(null)).toBe("cinematic");
    expect(workflowFor(undefined)).toBe("cinematic");
  });
  it("an explicit workflow wins over the old fields; an unknown id is ignored", () => {
    expect(workflowFor({ workflow: "social", style: "ad" })).toBe("social");
    expect(workflowFor({ workflow: "cgi-product", style: "social" })).toBe("social");
  });
});

describe("presets reproduce today's style branches exactly", () => {
  it("planner blocks: none / default -> none; calm_wide, social, ad -> their block", () => {
    expect(plannerBlocksFor({})).toEqual([]);
    expect(plannerBlocksFor({ style: "default" })).toEqual([]);
    expect(plannerBlocksFor({ style: "calm_wide" })).toEqual(["calm_wide"]);
    expect(plannerBlocksFor({ style: "social" })).toEqual(["social"]);
    expect(plannerBlocksFor({ style: "ad" })).toEqual(["ad"]);
    expect(plannerBlocksFor({ style: "ad", adLook: "ugc-phone" })).toEqual(["ad"]);
  });
  it("plan checks: the same style gates checkCalmWide / checkSocial / checkAd use", () => {
    expect(checksFor({})).toEqual([]);
    expect(checksFor({ style: "calm_wide" })).toEqual(["calmWide"]);
    expect(checksFor({ style: "social" })).toEqual(["social"]);
    expect(checksFor({ style: "ad", adLook: "brand-overcast" })).toEqual(["ad"]);
  });
  it("plan style round-trips (the plan keeps the style it was made with)", () => {
    for (const s of PLAN_STYLES) expect(planStyleFor({ style: s })).toBe(s);
    expect(planStyleFor({})).toBe("default");
  });
  it("looks: an ad keeps the look the user picked; a look the preset does not allow, or none, gives no look (as today)", () => {
    expect(workflowLook({ style: "ad", adLook: "ugc-phone" })).toBe("ugc-phone");
    expect(workflowLook({ style: "ad", adLook: "brand-teal-orange" })).toBe("brand-teal-orange");
    expect(workflowLook({ style: "ad" })).toBeUndefined();
    expect(workflowLook({ style: "social", adLook: "ugc-phone" })).toBeUndefined();
    expect(workflowLook({})).toBeUndefined();
  });
});

describe("registry consistency", () => {
  const presets = listWorkflows();
  it("every listed preset is registered under its own id", () => {
    expect(presets.length).toBeGreaterThanOrEqual(4);
    for (const p of presets) { expect(WORKFLOWS[p.id]).toBe(p); expect(isWorkflowId(p.id)).toBe(true); expect(getWorkflow(p.id)).toBe(p); }
  });
  it.each(listWorkflows().map((p) => [p.id, p] as const))("%s: valid looks, styles, aspects, caps", (_id, p) => {
    for (const l of p.looks) expect(Object.keys(LOOK_PRESETS)).toContain(l);
    expect(PLAN_STYLES).toContain(p.planStyle);
    for (const s of p.planStyles ?? []) expect(PLAN_STYLES).toContain(s);
    expect(p.aspects.length).toBeGreaterThan(0);
    expect(p.maxSec).toBeGreaterThan(0);
    expect(p.costCapUsd).toBeGreaterThan(0);
    expect(p.capRefSec).toBeGreaterThan(0);
    expect(p.label.length).toBeLessThanOrEqual(24);
    expect(p.blurb.length).toBeLessThanOrEqual(110);
    if (p.render.heroEngine) expect(p.render.heroEngine).not.toBe(p.render.engine);
  });
  it("the two ad presets split AD_LOOKS between them with nothing missing", () => {
    expect([...WORKFLOWS["ad-ugc"].looks, ...WORKFLOWS["ad-brand"].looks].sort()).toEqual([...AD_LOOKS].sort());
  });
  it("the social preset keeps the Part 8 format (9:16 only, 35 s)", () => {
    expect(workflowPresetFor({ style: "social" }).aspects).toEqual(["9:16"]);
    expect(workflowPresetFor({ style: "social" }).maxSec).toBe(35);
  });
});

describe("capFor", () => {
  it("the base cap up to capRefSec, then linear in the film's length", () => {
    const p = getWorkflow("cinematic");
    expect(capFor(p, 15)).toBe(p.costCapUsd);
    expect(capFor(p, 30)).toBe(p.costCapUsd);
    expect(capFor(p, 60)).toBe(Math.round(p.costCapUsd * 2 * 100) / 100);
  });
});

describe("brandSteps (assembly finishing per preset)", () => {
  it("both ad presets run packshot, logo, C2PA and aspect versions; films and social clips run none", async () => {
    const { brandSteps } = await import("./index");
    expect(brandSteps({ style: "ad", adLook: "ugc-phone" })).toEqual({ packshot: true, logo: true, c2pa: true, variants: true, any: true });
    expect(brandSteps({ style: "ad" }).any).toBe(true);
    expect(brandSteps({}).any).toBe(false);
    expect(brandSteps({ style: "social" }).any).toBe(false);
    expect(brandSteps(null).any).toBe(false);
  });
});
