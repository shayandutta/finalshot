import { describe, expect, it } from "vitest";
import { getWorkflow, listWorkflows, presetPriceHint, suggestWorkflow, type WorkflowId } from "./index";
import { SessionCreateBody, withFormat } from "../agent";

const ALL = listWorkflows().map((p) => p.id);
const WITH_TRANSITION = [...ALL, "transition"] as WorkflowId[];

describe("suggestWorkflow (the composer's suggestion chip)", () => {
  it.each([
    ["I sit at my desk recording a video. I snap my fingers and suddenly I'm in Tokyo at night", "transition"],
    ["She teleports from her kitchen to the surface of Mars", "transition"],
    ["the world changes around him while he keeps talking", "transition"],
    ["he transitions to a busy market in Marrakech", "transition"],
    ["A UGC unboxing of our new running shoe", "ad-ugc"],
    ["A 30 second commercial for a coffee brand at dawn", "ad-brand"],
    ["an ad for @northfield-can", "ad-brand"],
    ["a quick reel for my instagram about my morning routine", "social"],
  ])("%s -> %s", (text, id) => expect(suggestWorkflow(text, WITH_TRANSITION)?.id).toBe(id));

  it("plain story ideas get no suggestion (the default stays)", () => {
    for (const t of ["A woman in a red cloak walks through a misty forest at dusk", "Two old friends meet at a train station", "a lighthouse keeper's last night"]) {
      expect(suggestWorkflow(t, WITH_TRANSITION)).toBeUndefined();
    }
  });
  it("words inside other words do not trigger (adventure, shadow, reelection)", () => {
    expect(suggestWorkflow("an adventure in the shadows before the reelection", WITH_TRANSITION)).toBeUndefined();
  });
  it("an unregistered preset is never suggested", () => {
    expect(suggestWorkflow("suddenly she is in Paris", ["cinematic", "social"])).toBeUndefined();
  });
  it("every suggestion carries a one-line reason", () => {
    expect(suggestWorkflow("a tiktok about cats", WITH_TRANSITION)?.reason).toMatch(/vertical/);
  });
});

describe("withFormat with an explicit workflow (the server applies the preset's defaults)", () => {
  const body = (over: Record<string, unknown>) => SessionCreateBody.parse({ text: "a test film idea", ...over });
  it("social: 9:16 and at most 35 s whatever the composer sent", () => {
    const b = withFormat(body({ workflow: "social", aspect: "16:9", durationSec: 60 }));
    expect([b.style, b.aspect, b.durationSec]).toEqual(["social", "9:16", 35]);
  });
  it("ad-ugc: style ad, the UGC look, an aspect it offers; ad-brand keeps the user's brand look", () => {
    const u = withFormat(body({ workflow: "ad-ugc", aspect: "4:3" }));
    expect([u.style, u.adLook, u.aspect]).toEqual(["ad", "ugc-phone", "9:16"]);
    const b = withFormat(body({ workflow: "ad-brand", adLook: "brand-teal-orange", aspect: "16:9" }));
    expect([b.style, b.adLook, b.aspect]).toEqual(["ad", "brand-teal-orange", "16:9"]);
    expect(withFormat(body({ workflow: "ad-brand", adLook: "ugc-phone" })).adLook).toBe("brand-overcast"); // not a brand look -> the default
  });
  it("cinematic keeps calm wide; any other style is reset to the preset's", () => {
    expect(withFormat(body({ workflow: "cinematic", style: "calm_wide" })).style).toBe("calm_wide");
    expect(withFormat(body({ workflow: "cinematic", style: "social" })).style).toBe("default");
  });
  it("no workflow: exactly the old rules (old clients)", () => {
    const b = withFormat(body({ style: "social", aspect: "16:9", durationSec: 60 }));
    expect([b.aspect, b.durationSec]).toEqual(["9:16", 35]);
    expect(withFormat(body({ aspect: "4:3", durationSec: 30 }))).toMatchObject({ aspect: "4:3", durationSec: 30 });
  });
  it("the session body accepts known workflows only", () => {
    expect(SessionCreateBody.safeParse({ text: "abc", workflow: "cgi-product" }).success).toBe(false);
    expect(SessionCreateBody.safeParse({ text: "abc", workflow: "ad-ugc" }).success).toBe(true);
  });
});

describe("presetPriceHint (the picker's rough price line)", () => {
  it("positive, grows with length, and a Veo-every-shot ad costs more than a Wan film", () => {
    for (const p of listWorkflows()) {
      expect(presetPriceHint(p, 15)).toBeGreaterThan(0);
      expect(presetPriceHint(p, 30)).toBeGreaterThan(presetPriceHint(p, 15));
    }
    expect(presetPriceHint(getWorkflow("ad-ugc"), 30)).toBeGreaterThan(presetPriceHint(getWorkflow("cinematic"), 30));
  });
  it("every hint for the cap's reference length stays under the preset's cap (a hint above the cap would be refused)", () => {
    for (const p of listWorkflows()) expect(presetPriceHint(p, p.capRefSec)).toBeLessThanOrEqual(p.costCapUsd);
  });
});
