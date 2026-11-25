import { describe, expect, it } from "vitest";
import { ASPECT_IDS, SessionCreateBody } from "../agent";
import { getStyleBible, isStyleBibleId, listStyleBibles, STYLE_BIBLE_IDS } from "./bibles";
import { nearestStyleLens, styleKeyframeLines, stylePlannerBlock, styleVideoLines } from "./prompts";

/** Real directors / films whose names must never reach a prompt (the bibles describe craft, not people). */
const REAL_NAMES = /\b(wes|anderson|kubrick|nolan|spielberg|fincher|tarantino|bay|scorsese|villeneuve|safdie|greengrass|budapest|transformers)\b/i;

describe("gap #7 style bibles", () => {
  it("ships the four bibles with every field filled", () => {
    expect(STYLE_BIBLE_IDS).toEqual(["symmetric-pastel", "natural-commercial", "teal-orange-blockbuster", "gritty-handheld"]);
    for (const b of listStyleBibles()) {
      expect(b.label && b.blurb && b.grade && b.acting.notes && b.moves.rule).toBeTruthy();
      expect(b.framing.length).toBeGreaterThan(0);
      expect(b.palette.length).toBeGreaterThanOrEqual(3);
      expect(b.lens.mm.length).toBeGreaterThan(0);
      expect(b.moves.allowed.length).toBeGreaterThan(0);
      expect(b.moves.never.length).toBeGreaterThan(0);
      expect(ASPECT_IDS).toContain(b.defaultAspect);
    }
    expect([getStyleBible("symmetric-pastel").framing[0], getStyleBible("symmetric-pastel").acting.register, getStyleBible("symmetric-pastel").defaultAspect]).toEqual(["symmetric", "deadpan", "4:3"]);
    expect(getStyleBible("teal-orange-blockbuster").defaultAspect).toBe("2.39:1");
    expect(getStyleBible("gritty-handheld").moves.allowed).toContain("handheld");
    expect(getStyleBible("natural-commercial").acting.register).toBe("naturalistic");
    expect(isStyleBibleId("symmetric-pastel")).toBe(true);
    expect(isStyleBibleId("wes")).toBe(false);
  });

  it("never names a real director or film, in the data or in any prompt line", () => {
    for (const b of listStyleBibles()) {
      const all = [JSON.stringify(b), ...styleKeyframeLines(b), ...styleVideoLines(b), stylePlannerBlock(b)].join("\n");
      expect(all).not.toMatch(REAL_NAMES);
    }
  });

  it("keyframe lines carry framing, palette, lens and grade; video lines carry moves and acting", () => {
    const k = styleKeyframeLines("symmetric-pastel");
    expect(k[0]).toMatch(/^Perfectly symmetrical composition and centred composition/);
    expect(k.join(" ")).toMatch(/dusty pink/);
    expect(k.join(" ")).toMatch(/27mm \/ 40mm lenses/);
    expect(k.join(" ")).toMatch(/Grade: soft even light/);
    const v = styleVideoLines("gritty-handheld");
    expect(v[0]).toMatch(/^Camera: handheld throughout.*never crane/);
    expect(v[1]).toMatch(/^Acting: raw and naturalistic/);
    for (const line of [...k, ...v]) {
      expect(line).toMatch(/[^.]\.$/); // one full stop, no doubled punctuation
      expect(line[0]).toBe(line[0]!.toUpperCase());
    }
  });

  it("planner block: one section per rule, lens choices named for spec.lensMm", () => {
    const p = stylePlannerBlock("teal-orange-blockbuster");
    expect(p.split("\n").map((l) => l.split(":")[0])).toEqual(['Style bible "Teal & orange blockbuster" (every shot follows it)', "FRAMING", "PALETTE", "LENSES", "CAMERA MOVES", "ACTING", "GRADE"]);
    expect(p).toMatch(/Pick "spec.lensMm" from 24, 40, 75/);
    expect(p).toMatch(/Never: shaky handheld/);
  });

  it("pure + stable: same input, same lines (parity-friendly)", () => {
    expect(styleKeyframeLines("natural-commercial")).toEqual(styleKeyframeLines(getStyleBible("natural-commercial")));
    expect(stylePlannerBlock("gritty-handheld")).toBe(stylePlannerBlock("gritty-handheld"));
    expect(() => styleKeyframeLines("nope" as never)).toThrow(/unknown style bible/);
  });

  it("nearestStyleLens snaps to the package", () => {
    expect(nearestStyleLens("symmetric-pastel", 85)).toBe(40);
    expect(nearestStyleLens("natural-commercial", 60)).toBe(50);
  });

  it("session: styleBible is optional and validated", () => {
    expect(SessionCreateBody.parse({ text: "a film" }).styleBible).toBeUndefined();
    expect(SessionCreateBody.parse({ text: "a film", styleBible: "gritty-handheld" }).styleBible).toBe("gritty-handheld");
    expect(() => SessionCreateBody.parse({ text: "a film", styleBible: "auteur" })).toThrow();
  });
});
