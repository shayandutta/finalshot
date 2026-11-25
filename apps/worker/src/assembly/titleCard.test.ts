import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { BrandKit } from "@frameloop/shared";
import { firstFrameEdgeColour, joinTitleCard, TITLE_CARD_SEC, titleCardLook } from "./brand";

/** Ads gap #14: the opening title card on generated media (lavfi colours / test patterns, no people). $0. */
const dir = mkdtempSync(join(tmpdir(), "titlecard-test-"));
const clip = (src: string, sec: number, audio: boolean) => {
  const f = join(dir, `c${Math.random()}.mp4`);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `${src}${src.endsWith("=") ? "" : ":"}s=480x270:r=24:d=${sec}`, ...(audio ? ["-f", "lavfi", "-i", `sine=f=440:d=${sec}`, "-c:a", "aac", "-shortest"] : []), "-c:v", "libx264", "-pix_fmt", "yuv420p", f]);
  return readFileSync(f);
};
const save = (b: Buffer) => { const f = join(dir, `o${Math.random()}.mp4`); writeFileSync(f, b); return f; };
const duration = (f: string) => Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]).toString());
const firstFrame = (f: string) => execFileSync("ffmpeg", ["-v", "error", "-i", f, "-frames:v", "1", "-vf", "scale=16:9:flags=area,format=rgb24", "-f", "rawvideo", "-"]);
const meanDiff = (a: Buffer, b: Buffer) => a.reduce((s, v, i) => s + Math.abs(v - (b[i] ?? 0)), 0) / a.length;
const kit: Pick<BrandKit, "colours" | "font"> = { colours: { primary: "ff9933", secondary: "2e3a59", text: "f2eee6", bg: "2e3a59" }, font: "instrument-serif" };

describe("ads gap #14: title card", () => {
  it("look: the kit when there is one, else the first frame's edge colour in Instrument Serif", () => {
    expect(titleCardLook("abcdef", kit)).toEqual({ kit, source: "kit" });
    const fb = titleCardLook("336699");
    expect(fb.source).toBe("first-frame");
    expect(fb.kit.colours.bg).toBe("336699");
    expect(fb.kit.font).toBe("instrument-serif");
    // "sans": a serif kit / no kit draws in Inter Tight; a sans kit font is kept
    expect(titleCardLook("336699", undefined, "sans").kit.font).toBe("inter-tight");
    expect(titleCardLook("abcdef", kit, "sans")).toEqual({ kit: { ...kit, font: "inter-tight" }, source: "kit" });
    expect(titleCardLook("abcdef", { ...kit, font: "outfit" }, "sans").kit.font).toBe("outfit");
  });
  it("first-frame edge colour of a flat clip is its colour", async () => {
    const edge = await firstFrameEdgeColour(clip("color=c=0x336699", 1, false));
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(edge.slice(i, i + 2), 16));
    expect(Math.abs(r! - 0x33) + Math.abs(g! - 0x66) + Math.abs(b! - 0x99)).toBeLessThan(15);
  });
  it("with a kit: duration grows by the card length, the first frame changes, audio kept", async () => {
    const film = clip("testsrc2=", 2, true);
    const before = save(film);
    const { film: out, record } = await joinTitleCard(film, { text: "Morning Run", style: "serif" }, kit);
    const after = save(out);
    expect(duration(after) - duration(before)).toBeGreaterThan(TITLE_CARD_SEC - 0.15);
    expect(duration(after) - duration(before)).toBeLessThan(TITLE_CARD_SEC + 0.15);
    expect(meanDiff(firstFrame(before), firstFrame(after))).toBeGreaterThan(20);
    expect(record).toMatchObject({ text: "Morning Run", source: "kit", font: "instrument-serif", sec: TITLE_CARD_SEC });
    expect(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", after]).toString()).toMatch(/audio/);
  });
  it("without a kit: the card is the first frame's colour; sans draws in Inter Tight", async () => {
    const film = clip("color=c=0x336699", 2, false);
    const before = save(film);
    const { film: out, record } = await joinTitleCard(film, { text: "Blue Hour", style: "sans" }, undefined);
    const after = save(out);
    expect(duration(after) - duration(before)).toBeGreaterThan(TITLE_CARD_SEC - 0.15);
    expect(record.source).toBe("first-frame");
    expect(record.font).toBe("inter-tight");
    expect(record.note).toBeUndefined();
    // the card's corner (background) is the film's colour, at the very start (after the 0.3 s fade, t = 0.5)
    const corner = execFileSync("ffmpeg", ["-v", "error", "-ss", "0.5", "-i", after, "-frames:v", "1", "-vf", "crop=8:8:0:0,scale=1:1:flags=area,format=rgb24", "-f", "rawvideo", "-"]);
    expect(Math.abs(corner[0]! - 0x33) + Math.abs(corner[1]! - 0x66) + Math.abs(corner[2]! - 0x99)).toBeLessThan(20);
  });
});
