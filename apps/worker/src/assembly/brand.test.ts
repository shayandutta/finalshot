import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SAFE_ZONES } from "@frameloop/shared";
import { appendPackshot, edgeColour, textOn, c2paAvailable, c2paManifest, c2paSign, cropFor, logoSkipRanges, overlayLogo, PACKSHOT_SEC, reframe, variantAspects } from "./brand";

const dir = mkdtempSync(join(tmpdir(), "brand-test-"));
const probe = (b: Buffer) => {
  const f = join(dir, `p${Math.random()}.mp4`);
  writeFileSync(f, b);
  return JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height:format=duration", "-of", "json", f]).toString()) as { streams: { codec_type: string; width?: number; height?: number }[]; format: { duration: string } };
};
const synth = (w: number, h: number, sec: number, audio: boolean) => {
  const f = join(dir, `s${w}x${h}${audio}.mp4`);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=s=${w}x${h}:r=24:d=${sec}`, ...(audio ? ["-f", "lavfi", "-i", `sine=f=440:d=${sec}`, "-c:a", "aac", "-shortest"] : []), "-c:v", "libx264", "-pix_fmt", "yuv420p", f]);
  return readFileSync(f);
};
const png = (w: number, h: number, colour: string) => {
  const f = join(dir, `${colour}${w}.png`);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=${colour}:s=${w}x${h}`, "-frames:v", "1", f]);
  return readFileSync(f);
};

describe("pure parts", () => {
  it("crop never stretches and follows the focus", () => {
    expect(cropFor(1920, 1080, "9:16")).toEqual({ w: 606, h: 1080, x: 657, y: 0 });
    expect(cropFor(1920, 1080, "9:16", 0).x).toBe(0);
    expect(cropFor(1920, 1080, "9:16", 1).x).toBe(1920 - 606);
    expect(cropFor(1080, 1920, "1:1")).toEqual({ w: 1080, h: 1080, x: 0, y: 420 });
  });
  it("variants are only crops (never upscale a strip)", () => {
    expect(variantAspects(1080, 1920)).toEqual(["1:1"]);
    expect(variantAspects(1920, 1080)).toEqual(["1:1", "9:16"]);
  });
  it("backdrop = the photo's edge colour (the centre, e.g. the product, does not count)", () => {
    const n = 4;
    const img = Buffer.alloc(n * n * 3, 200);
    for (const i of [5, 6, 9, 10]) img.fill(0, i * 3, i * 3 + 3); // dark product in the middle
    expect(edgeColour(img, n)).toBe("c8c8c8");
  });
  it("CTA text stays readable: dark on a light backdrop, light on a dark one", () => {
    expect(textOn("dcdcdc")).toEqual([0x1c, 0x1a, 0x17]);
    expect(textOn("1e2a33")).toEqual([0xf2, 0xee, 0xe6]);
  });
  it("manifest says AI-made (IPTC trainedAlgorithmicMedia)", () => {
    expect(JSON.stringify(c2paManifest("ad"))).toContain("trainedAlgorithmicMedia");
  });
});

describe("ffmpeg chain (real files, synthetic video)", () => {
  it("packshot adds PACKSHOT_SEC, keeps size and audio", async () => {
    const out = await appendPackshot(synth(540, 960, 2, true), png(400, 600, "white"), "Try it today");
    const p = probe(out);
    const v = p.streams.find((s) => s.codec_type === "video")!;
    expect([v.width, v.height]).toEqual([540, 960]);
    expect(p.streams.some((s) => s.codec_type === "audio")).toBe(true);
    expect(Number(p.format.duration)).toBeCloseTo(2 + PACKSHOT_SEC, 0);
  }, 60_000);
  it("logo overlay and a reframe keep a valid film", async () => {
    const withLogo = await overlayLogo(synth(960, 540, 1, false), png(200, 80, "red"));
    const sq = await reframe(withLogo, "1:1");
    const v = probe(sq).streams.find((s) => s.codec_type === "video")!;
    expect([v.width, v.height]).toEqual([540, 540]);
  }, 60_000);
  it("logo stays off the cards: absent over the title card / graphics / packshot ranges, present on live action", async () => {
    const f = join(dir, "blue4.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0x0000ff:s=960x540:r=24:d=4", "-c:v", "libx264", "-pix_fmt", "yuv420p", f]);
    // title card 0-0.8 s, a graphic at 1.5-2.2 s (title-shifted), packshot = the last 0.8 s
    const skip = logoSkipRanges({ titleCard: { sec: 0.8 }, graphics: { inserted: [{ outSec: [0.7, 1.4] }] } });
    expect(skip).toEqual([[0, 0.8], [1.5, 2.2]]);
    const out = join(dir, "logo-skip.mp4");
    writeFileSync(out, await overlayLogo(readFileSync(f), png(200, 80, "red"), { skip, tailSec: 0.8 }));
    const zone = SAFE_ZONES["16:9"]!;
    const at = (t: number) => {
      const raw = execFileSync("ffmpeg", ["-v", "error", "-ss", String(t), "-i", out, "-frames:v", "1", "-vf", `crop=8:8:${Math.round(960 * zone.left) + 20}:${Math.round(540 * zone.top) + 10},scale=1:1:flags=area,format=rgb24`, "-f", "rawvideo", "-"]);
      return [raw[0]!, raw[1]!, raw[2]!];
    };
    const isRed = (c: number[]) => c[0]! > 180 && c[2]! < 80;
    const isBlue = (c: number[]) => c[2]! > 180 && c[0]! < 80;
    expect(isBlue(at(0.4))).toBe(true); // title card
    expect(isRed(at(1.1))).toBe(true); // live action
    expect(isBlue(at(1.85))).toBe(true); // graphic
    expect(isRed(at(2.8))).toBe(true); // live action
    expect(isBlue(at(3.6))).toBe(true); // packshot tail
  }, 60_000);
  it("logoSkipRanges: nothing recorded -> none; a failed title card shifts nothing", () => {
    expect(logoSkipRanges(null)).toEqual([]);
    expect(logoSkipRanges({ titleCard: { text: "x", problem: "boom" }, graphics: { inserted: [{ outSec: [1, 2] }, { kind: "headline" }] } })).toEqual([[1, 2]]);
  });
  it("C2PA: signs with the test certificate when no production cert is set", async () => {
    if (!(await c2paAvailable())) return;
    const r = await c2paSign(synth(320, 240, 1, false), "test ad", {});
    expect(r?.signer).toBe("test");
    const f = join(dir, "signed.mp4");
    writeFileSync(f, r!.film);
    expect(execFileSync("c2patool", [f]).toString()).toContain("trainedAlgorithmicMedia");
  }, 60_000);
});

describe("E5 in the edit", () => {
  it("an ad with a real product photo drops the farsight end card (the packshot card replaces it)", async () => {
    const { structureOf } = await import("./processor");
    expect(structureOf({ endCard: { text: "Try it" }, brand: { productKey: "k" } }, ["s1"]).endCard).toBeUndefined();
    expect(structureOf({ endCard: { text: "Try it" } }, ["s1"]).endCard).toEqual({ text: "Try it" });
  });
});
