import { describe, expect, it } from "vitest";
import { ASPECT_IDS, centreCropOf, filmFpsOf, filmSizeFor, imageSizeFor, renderAspect, SessionCreateBody, sizeFor, videoSizeFor, withFormat } from "./agent";
import { getWorkflow } from "./workflows/index";

describe("gap #13 formats: 4:3 and 2.39:1", () => {
  it("existing aspects keep their sizes (render size = film size)", () => {
    for (const a of ["16:9", "9:16", "1:1", "4:3"] as const) {
      expect(renderAspect(a)).toBe(a);
      expect(videoSizeFor(a, "modal:wan22")).toEqual(filmSizeFor(a, "modal:wan22"));
      expect(videoSizeFor(a)).toEqual(sizeFor(a));
    }
    expect([videoSizeFor("16:9", "modal:wan22"), sizeFor("16:9"), imageSizeFor("16:9")]).toEqual([{ width: 1280, height: 720 }, { width: 832, height: 480 }, { width: 1024, height: 576 }]);
    expect(videoSizeFor(undefined)).toEqual({ width: 832, height: 480 });
  });
  it("2.39:1 renders keyframes and clips at 16:9 and assembles a scope film (even sizes)", () => {
    expect(renderAspect("2.39:1")).toBe("16:9");
    expect(imageSizeFor("2.39:1")).toEqual({ width: 1024, height: 576 });
    expect(videoSizeFor("2.39:1", "modal:wan22")).toEqual({ width: 1280, height: 720 });
    expect(videoSizeFor("2.39:1")).toEqual({ width: 832, height: 480 });
    const hd = filmSizeFor("2.39:1", "modal:wan22");
    const sd = filmSizeFor("2.39:1");
    expect(hd).toEqual({ width: 1280, height: 536 });
    expect(sd).toEqual({ width: 832, height: 348 });
    for (const s of [hd, sd]) {
      expect(s.width % 2 + s.height % 2).toBe(0);
      expect(s.width / s.height).toBeCloseTo(2.39, 1);
    }
  });
  it("centre crop: a 16:9 render keeps the middle ~74% of its height for scope, ~75% of its width for 4:3", () => {
    const scope = centreCropOf(1280, 720, "2.39:1");
    expect(scope.keepW).toBe(1);
    expect(scope.keepH).toBeCloseTo(0.744, 2);
    const four = centreCropOf(1280, 720, "4:3");
    expect(four.keepH).toBe(1);
    expect(four.keepW).toBeCloseTo(0.75, 2);
    expect(centreCropOf(1280, 720, "16:9")).toEqual({ keepW: 1, keepH: 1 });
  });
  it("session schema: every aspect parses; fps 24/25/30 only; old bodies unchanged", () => {
    for (const a of ASPECT_IDS) expect(SessionCreateBody.parse({ text: "a film", aspect: a }).aspect).toBe(a);
    expect(SessionCreateBody.parse({ text: "a film" })).toMatchObject({ aspect: "16:9" });
    expect(SessionCreateBody.parse({ text: "a film" }).fps).toBeUndefined();
    expect(SessionCreateBody.parse({ text: "a film", fps: 30 }).fps).toBe(30);
    expect(() => SessionCreateBody.parse({ text: "a film", fps: 60 })).toThrow();
    expect(() => SessionCreateBody.parse({ text: "a film", aspect: "21:9" })).toThrow();
  });
  it("presets: the short film and brand ad offer scope + 4:3; social stays vertical; withFormat keeps a scope pick", () => {
    expect(getWorkflow("cinematic").aspects).toContain("2.39:1");
    expect(getWorkflow("ad-brand").aspects).toEqual(["16:9", "9:16", "1:1", "4:3", "2.39:1"]);
    expect(getWorkflow("social").aspects).toEqual(["9:16"]);
    const body = { text: "x", aspect: "2.39:1", durationSec: 30, attachmentIds: [], inputKind: "idea" as const };
    expect(withFormat({ ...body, workflow: "cinematic" }).aspect).toBe("2.39:1");
    expect(withFormat({ ...body, workflow: "social" }).aspect).toBe("9:16");
  });
  it("filmFpsOf: the first user message's fps; absent or odd -> 24", () => {
    expect(filmFpsOf(undefined)).toBe(24);
    expect(filmFpsOf([{ role: "user", text: "x" }])).toBe(24);
    expect(filmFpsOf([{ role: "user", fps: 30 }])).toBe(30);
    expect(filmFpsOf([{ role: "user", fps: 25 }])).toBe(25);
    expect(filmFpsOf([{ role: "user", fps: 60 }])).toBe(24);
  });
});
