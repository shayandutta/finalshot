import { describe, expect, it } from "vitest";
import { BrandKitBody, brandCardColours, CARD_MIN_CONTRAST, contrastRatio, hexRgb, isSansFont, readableText } from "./brandKit";

describe("gap #14 brand kit", () => {
  it("schema: hex colours normalised (#, case, 3-digit), font defaults, tagline <= 80", () => {
    const k = BrandKitBody.parse({ name: "Northfield", colours: { primary: "#FF9933", secondary: "#abc", text: "f2eee6", bg: " #111111 " } });
    expect(k.colours).toEqual({ primary: "ff9933", secondary: "aabbcc", text: "f2eee6", bg: "111111" });
    expect(k.font).toBe("instrument-serif");
    expect(BrandKitBody.parse({ name: "x", colours: { primary: "000", secondary: "000", text: "000", bg: "000" }, font: "inter-tight" }).font).toBe("inter-tight");
    expect(BrandKitBody.parse({ name: "x", colours: { primary: "000", secondary: "000", text: "000", bg: "000" }, font: "outfit" }).font).toBe("outfit");
    expect([isSansFont("inter-tight"), isSansFont("outfit"), isSansFont("instrument-serif")]).toEqual([true, true, false]);
    expect(k.tagline).toBe("");
    expect(() => BrandKitBody.parse({ name: "x", colours: { primary: "red", secondary: "000", text: "000", bg: "000" } })).toThrow();
    expect(() => BrandKitBody.parse({ name: "x", colours: { primary: "000", secondary: "000", text: "000", bg: "000" }, font: "comic-sans" })).toThrow();
    expect(() => BrandKitBody.parse({ name: "x", colours: { primary: "000", secondary: "000", text: "000", bg: "000" }, tagline: "a".repeat(81) })).toThrow();
    expect(() => BrandKitBody.parse({ name: "", colours: { primary: "000", secondary: "000", text: "000", bg: "000" } })).toThrow();
  });

  it("contrast ratio matches WCAG reference values", () => {
    expect(contrastRatio("000000", "ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("ffffff", "ffffff")).toBeCloseTo(1, 5);
    expect(contrastRatio("777777", "ffffff")).toBeCloseTo(4.48, 2);
    expect(contrastRatio("ffffff", "000000")).toBe(contrastRatio("000000", "ffffff"));
  });

  it("readable text: the kit's own colour when it reads, the next kit colour, else ink or bone", () => {
    expect(readableText("111111", ["f2eee6"])).toMatchObject({ hex: "f2eee6", fromKit: true });
    expect(readableText("ffffff", ["fafafa", "1a2b3c"])).toMatchObject({ hex: "1a2b3c", fromKit: true });
    const fallbackLight = readableText("ffffff", ["fefefe", "f0f0f0"]);
    expect(fallbackLight).toMatchObject({ hex: "1c1a17", fromKit: false });
    expect(readableText("0a0a0a", ["111111"])).toMatchObject({ hex: "f2eee6", fromKit: false });
    for (const bg of ["ff9933", "2e3a59", "ffff00", "777777", "e0d4f7"]) expect(readableText(bg, ["808080"]).ratio).toBeGreaterThanOrEqual(CARD_MIN_CONTRAST);
  });

  it("card colours: background from the kit, text contrast-checked", () => {
    const c = brandCardColours({ colours: { primary: "ffd1dc", secondary: "fff5cc", text: "fff0f0", bg: "fde2e4" } });
    expect(c.bg).toBe("fde2e4");
    expect(c.fromKit).toBe(false);
    expect(c.ratio).toBeGreaterThanOrEqual(CARD_MIN_CONTRAST);
    expect(hexRgb("1a2b3c")).toEqual([26, 43, 60]);
  });
});
