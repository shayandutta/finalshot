import { describe, expect, it } from "vitest";
import { adBlock, checkAd, overlayTop, SAFE_ZONES } from "./adMode";

const plan = (over: Partial<Parameters<typeof checkAd>[0]> = {}) => ({
  style: "ad",
  subjects: [{ id: "p1", kind: "product", name: "Northfield can" }],
  shots: [
    { id: "s1", order: 1, durationSec: 3, subjectIds: ["p1"] },
    { id: "s2", order: 2, durationSec: 4, subjectIds: [] },
    { id: "s3", order: 3, durationSec: 3, subjectIds: ["p1"] },
  ],
  endCard: { text: "Try it today" },
  overlays: [{ shotId: "s1", text: "Mornings, fixed." }],
  ...over,
});

describe("checkAd", () => {
  it("a good ad passes; other styles are not checked", () => {
    expect(checkAd(plan())).toEqual([]);
    expect(checkAd(plan({ style: "social", subjects: [] }))).toEqual([]);
  });
  it("the product must exist, appear within 3 s, and close the ad", () => {
    expect(checkAd(plan({ subjects: [] }))[0]).toMatch(/kind": "product"/);
    const late = checkAd(plan({ shots: [{ id: "s1", order: 1, durationSec: 4, subjectIds: [] }, { id: "s2", order: 2, durationSec: 3, subjectIds: ["p1"] }] }));
    expect(late[0]).toMatch(/first appears at 4 s/);
    const noPack = checkAd(plan({ shots: [{ id: "s1", order: 1, durationSec: 3, subjectIds: ["p1"] }, { id: "s2", order: 2, durationSec: 3, subjectIds: [] }] }));
    expect(noPack.join(" ")).toMatch(/last shot \(s2\) must be the packshot/);
  });
  it("a short first shot counts by its cut length", () => {
    const r = checkAd(plan({ shots: [{ id: "s1", order: 1, durationSec: 5, spec: { cutSec: 1.5 }, subjectIds: [] }, { id: "s2", order: 2, durationSec: 3, subjectIds: ["p1"] }] }));
    expect(r).toEqual([]);
  });
  it("needs the CTA end card; at most 3 overlays; at most 60 s", () => {
    expect(checkAd(plan({ endCard: undefined })).join(" ")).toMatch(/call to action/);
    expect(checkAd(plan({ overlays: [1, 2, 3, 4].map((i) => ({ shotId: "s1", text: `${i}` })) })).join(" ")).toMatch(/at most 3 overlays/);
    expect(checkAd(plan({ shots: [{ id: "s1", order: 1, durationSec: 61, subjectIds: ["p1"] }] })).join(" ")).toMatch(/at most 60 s/);
  });
});

describe("safe zones", () => {
  it("9:16 text sits above the platform caption area (was 74% of the height)", () => {
    const top = overlayTop(1080, 1920, 96);
    expect(top).toBeLessThan(SAFE_ZONES["9:16"]!.bottom - 96 / 1920 + 0.001);
    expect(top + 96 / 1920).toBeLessThanOrEqual(SAFE_ZONES["9:16"]!.bottom);
  });
  it("16:9 keeps the old lower-third position", () => expect(overlayTop(1920, 1080, 67)).toBe(0.74));
});

describe("adBlock", () => {
  it("UGC vs brand feel, and the rules the ratings set", () => {
    expect(adBlock("ugc-phone")).toMatch(/phone video \(UGC\)/);
    expect(adBlock("brand-overcast")).toMatch(/cinematic brand film/);
    expect(adBlock(undefined)).toMatch(/no on-camera flash, no retouched skin, no golden backlight/);
  });
});
