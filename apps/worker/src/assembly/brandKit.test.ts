import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { contrastRatio, type BrandKit } from "@frameloop/shared";
import { appendPackshot, BRAND_CARD_SEC, brandCard, brandFontFor, brandKitFor, joinBrandCard, kitEndLine, packshotText, PACKSHOT_SEC, type KitPrisma } from "./brand";
import { kitEndCardOn, structureOf } from "./processor";
import { brandFonts } from "./editor";
import { rasterizeLine } from "./textRaster";

/** Gap #14 brand kit on generated media (lavfi test patterns and flat colours, no people). $0. */
const dir = mkdtempSync(join(tmpdir(), "brandkit-test-"));
const synth = (w: number, h: number, sec: number, audio: boolean, fps = 24) => {
  const f = join(dir, `s${w}x${h}${audio}${fps}.mp4`);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=s=${w}x${h}:r=${fps}:d=${sec}`, ...(audio ? ["-f", "lavfi", "-i", `sine=f=440:d=${sec}`, "-c:a", "aac", "-shortest"] : []), "-c:v", "libx264", "-pix_fmt", "yuv420p", f]);
  return readFileSync(f);
};
const png = (w: number, h: number, colour: string) => {
  const f = join(dir, `${colour}${w}.png`);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=${colour}:s=${w}x${h}`, "-frames:v", "1", f]);
  return readFileSync(f);
};
const info = (b: Buffer) => {
  const f = join(dir, `p${Math.random()}.mp4`);
  writeFileSync(f, b);
  const j = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height,r_frame_rate:format=duration", "-of", "json", f]).toString()) as { streams: { codec_type: string; width?: number; height?: number; r_frame_rate?: string }[]; format: { duration: string } };
  const v = j.streams.find((s) => s.codec_type === "video")!;
  const [n, d] = v.r_frame_rate!.split("/").map(Number);
  return { width: v.width!, height: v.height!, fps: n! / d!, duration: Number(j.format.duration), audio: j.streams.some((s) => s.codec_type === "audio"), file: f };
};
/** the mean RGB of a frame's centre-row band and of its top-left corner (the background) */
const pixel = (file: string, t: number, x: number, y: number) => {
  const raw = execFileSync("ffmpeg", ["-v", "error", "-ss", String(t), "-i", file, "-frames:v", "1", "-vf", `crop=4:4:${x}:${y},scale=1:1:flags=area,format=rgb24`, "-f", "rawvideo", "-"]);
  return [raw[0]!, raw[1]!, raw[2]!];
};

const kit: BrandKit = { name: "Northfield", colours: { primary: "ff9933", secondary: "2e3a59", text: "f2eee6", bg: "2e3a59" }, font: "instrument-serif", logoItemId: "logo1", tagline: "Taste the morning" };

describe("gap #14: pure parts", () => {
  it("packshot text: the kit's colour when it reads on the backdrop, else a readable one", () => {
    expect(packshotText("111111", kit)).toBe("f2eee6");
    const onLight = packshotText("f4f1ea", kit); // bone text is too faint on a white studio backdrop -> primary/secondary/ink
    expect(contrastRatio(onLight, "f4f1ea")).toBeGreaterThanOrEqual(3);
    expect(onLight).toBe("2e3a59");
  });
  it("end line: the plan's end-card line first, then the tagline, else none (logo only)", () => {
    expect(kitEndLine(kit, "Try it today")).toBe("Try it today");
    expect(kitEndLine(kit)).toBe("Taste the morning");
    expect(kitEndLine({ tagline: " " })).toBeUndefined();
  });
  it("kit end card only for ads without a product photo, with a kit; the editor then drops the farsight card", () => {
    const ad = { workflow: "ad-brand" as const, style: "ad" as const, adLook: "brand-overcast" as const };
    expect(kitEndCardOn(ad, true)).toBe(true);
    expect(kitEndCardOn(ad, false)).toBe(false);
    expect(kitEndCardOn({ ...ad, brand: { productKey: "p" } }, true)).toBe(false);
    expect(kitEndCardOn({ workflow: "cinematic" }, true)).toBe(false);
    expect(kitEndCardOn(null, true)).toBe(false);
    expect(structureOf({ endCard: { text: "Try it" } }, ["s1"], { brandEndCard: true }).endCard).toBeUndefined();
    expect(structureOf({ endCard: { text: "Try it" } }, ["s1"]).endCard).toEqual({ text: "Try it" }); // unchanged default
    // gap #9: a plan ending on a logo sting has neither the kit's end card nor the editor's
    const sting = [{ atEnd: true, scene: { kind: "logo_sting" as const, name: "Northfield", sec: 2.5 }, transition: "dissolve" as const }];
    expect(kitEndCardOn({ ...ad, graphics: sting }, true)).toBe(false);
    expect(structureOf({ endCard: { text: "Try it" }, graphics: sting }, ["s1"]).endCard).toBeUndefined();
  });
  it("brandKitFor: the kit + its logo key; no kit, a bad row or a missing table -> null (never throws)", async () => {
    const fake = (over: Partial<Record<keyof KitPrisma, unknown>> = {}): KitPrisma => ({
      project: { findUnique: async () => ({ userId: "u1" }) },
      brandKit: { findUnique: async () => ({ name: kit.name, colours: kit.colours, font: kit.font, logoItemId: "logo1", tagline: kit.tagline }) },
      libraryItem: { findFirst: async (a) => (a.where.id === "logo1" && a.where.userId === "u1" && a.where.kind === "logo" ? { assetId: "a1" } : null) },
      userAsset: { findFirst: async (a) => (a.where.id === "a1" && a.where.userId === "u1" ? { storageKey: "users/u1/logo.png" } : null) },
      ...over,
    } as KitPrisma);
    expect(await brandKitFor(fake(), "p1")).toEqual({ kit, logoKey: "users/u1/logo.png" });
    expect(await brandKitFor(fake({ brandKit: { findUnique: async () => null } }), "p1")).toBeNull();
    expect(await brandKitFor(fake({ brandKit: { findUnique: async () => ({ name: "x", colours: { primary: "nope" }, font: "instrument-serif", logoItemId: null, tagline: "" }) } }), "p1")).toBeNull();
    expect(await brandKitFor(fake({ brandKit: { findUnique: async () => { throw new Error('relation "BrandKit" does not exist'); } } }), "p1")).toBeNull();
  });
  it("fonts: the italic cut resolves next to the regular one (bundled OFL Instrument Serif)", () => {
    const regular = brandFontFor("instrument-serif");
    if (!regular) return; // no font in this checkout: the cards draw the logo only
    expect(brandFontFor("instrument-serif-italic")).toMatch(/-400-italic\.woff$/);
  });
  it("sans fonts: Inter Tight / Outfit resolve to the static WOFF 1.0 cuts and draw text unlike the serif", () => {
    const serif = brandFontFor("instrument-serif");
    const inter = brandFontFor("inter-tight");
    const outfit = brandFontFor("outfit");
    expect(inter).toMatch(/inter-tight-latin-600-normal\.woff$/);
    expect(outfit).toMatch(/outfit-latin-600-normal\.woff$/);
    const draw = (f: string) => rasterizeLine("Brand Film 24", brandFonts(f), 64, 4000, [255, 255, 255])!;
    const rasters = [inter!, outfit!, ...(serif ? [serif] : [])].map(draw);
    for (const r of rasters) {
      expect(r.width).toBeGreaterThan(100);
      let ink = 0;
      for (let i = 3; i < r.rgba.length; i += 4) ink += r.rgba[i]! > 128 ? 1 : 0;
      expect(ink).toBeGreaterThan(500); // non-empty raster
    }
    // differs from each other and from the serif: width, or (same size) the alpha pixels
    const differ = (a: (typeof rasters)[number], b: (typeof rasters)[number]) => a.width !== b.width || a.height !== b.height || !a.rgba.equals(b.rgba);
    expect(differ(rasters[0]!, rasters[1]!)).toBe(true);
    if (rasters[2]) { expect(differ(rasters[0]!, rasters[2])).toBe(true); expect(differ(rasters[1]!, rasters[2])).toBe(true); }
  });
});

describe("gap #14: ffmpeg cards on generated media", () => {
  it("brand card: the kit background, film size / fps / audio layout kept", async () => {
    const card = await brandCard(kit, { width: 640, height: 360, fps: 30, audio: true, line: kit.tagline, logo: png(200, 80, "red") });
    const m = info(card);
    expect([m.width, m.height, m.fps, m.audio]).toEqual([640, 360, 30, true]);
    expect(m.duration).toBeCloseTo(BRAND_CARD_SEC, 1);
    const [r, g, b] = pixel(m.file, 1.5, 8, 8); // a corner: the kit background 2e3a59
    expect(Math.abs(r - 0x2e) + Math.abs(g - 0x3a) + Math.abs(b - 0x59)).toBeLessThan(24);
  }, 60_000);
  it("joinBrandCard: end card appended (and a title card prepended) at the film's own rate", async () => {
    const film = synth(480, 200, 1, true, 25); // a scope-ish 25 fps film
    const end = info(await joinBrandCard(film, kit, "end", { line: "Taste the morning" }));
    expect([end.width, end.height, end.fps, end.audio]).toEqual([480, 200, 25, true]);
    expect(end.duration).toBeCloseTo(1 + BRAND_CARD_SEC, 0);
    const title = info(await joinBrandCard(synth(480, 200, 1, false), kit, "start", { line: "Northfield", sec: 1.5 }));
    expect(title.duration).toBeCloseTo(2.5, 0);
    const [r, g, b] = pixel(title.file, 0.6, 4, 4); // the title card comes first
    expect(Math.abs(r - 0x2e) + Math.abs(g - 0x3a) + Math.abs(b - 0x59)).toBeLessThan(24);
  }, 60_000);
  it("packshot with a kit keeps size and length (kit font + contrast-checked colour)", async () => {
    const out = info(await appendPackshot(synth(640, 360, 1, true), png(300, 300, "white"), "Taste the morning", kit));
    expect([out.width, out.height]).toEqual([640, 360]);
    expect(out.duration).toBeCloseTo(1 + PACKSHOT_SEC, 0);
  }, 60_000);
});
