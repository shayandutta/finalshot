/**
 * Lip-sync stream, the edit half ($0): the speaking shot's window, where its voice goes on the film timeline, the
 * ducking ranges, and the per-shot voice track (ffmpeg on test tones).
 */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import type { Edl, EdlEntry } from "./edl";
import { speechDuckRanges } from "./sound";
import { buildVoiceTrack, holdSpeechWindows, placementRanges, voicePlacements } from "./speech";

const ff = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const wav = (lavfi: string, sec: number) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", lavfi, "-t", String(sec), "-ac", "1", "-ar", "48000", "-f", "wav", "pipe:1"], { maxBuffer: 1 << 26 });
const durOf = (b: Buffer) => { const i = b.indexOf("data"); return b.readUInt32LE(i + 4) / 96000; };
/** RMS of a 16-bit mono WAV between two times. */
const rms = (b: Buffer, from: number, to: number) => {
  const d = b.indexOf("data") + 8;
  let s = 0, n = 0;
  for (let i = d + Math.floor(from * 48000) * 2; i < d + Math.floor(to * 48000) * 2 && i + 1 < b.length; i += 2) { const v = b.readInt16LE(i) / 32768; s += v * v; n++; }
  return Math.sqrt(s / Math.max(1, n));
};

const e = (shotId: string, inSec: number, outSec: number, extra: Partial<EdlEntry> = {}): EdlEntry => ({ shotId, inSec, outSec, cutIn: "hard", reason: "window", ...extra });
const edl = (entries: EdlEntry[]): Edl => ({ entries, fadeOutSec: 0, look: { heroShotId: entries[0]!.shotId, grade: "none", grain: 0 } });

describe("holdSpeechWindows", () => {
  it("a speaking shot starts on the clip's first frame and covers the line (never past the clip); others untouched", () => {
    const out = holdSpeechWindows(edl([e("sh1", 0.4, 3.4), e("sh2", 0.8, 2.8), e("sh3", 0.5, 2)]), new Map([["sh2", 3.1], ["sh3", 1]]), new Map([["sh1", 5], ["sh2", 5], ["sh3", 5]]));
    expect(out.entries[0]).toMatchObject({ inSec: 0.4, outSec: 3.4 });
    expect(out.entries[1]).toMatchObject({ inSec: 0, outSec: 3.15 });
    expect(out.entries[1]!.reason).toMatch(/held from the first frame for the spoken line/);
    expect(out.entries[2]).toMatchObject({ inSec: 0, outSec: 1.5 }); // the window was already longer than the line
    const short = holdSpeechWindows(edl([e("sh2", 0.5, 2)]), new Map([["sh2", 6]]), new Map([["sh2", 4]]));
    expect(short.entries[0]).toMatchObject({ inSec: 0, outSec: 4 });
  });
  it("leaves speed-changed entries and cold-open flashes alone; no speaking shots = same EDL object", () => {
    const base = edl([e("sh1", 0.2, 0.8, { kind: "cold_open" }), e("sh1", 0.5, 2.5, { speed: 0.5 })]);
    expect(holdSpeechWindows(base, new Map([["sh1", 2]]), new Map())).toBe(base);
    const none = edl([e("sh1", 0.5, 2.5)]);
    expect(holdSpeechWindows(none, new Map(), new Map())).toBe(none);
  });
});

describe("voicePlacements: the voice under each speaking entry follows the cut (mouth and voice stay in sync)", () => {
  it("source = line.inSec + entry.inSec, on screen as long as the entry and the line last, at the entry's film time", () => {
    const cut = edl([e("sh1", 0, 3), e("sh2", 0.5, 4.5), e("sh3", 0, 2)]);
    const p = voicePlacements(cut, new Map([["sh2", { assetId: "r", inSec: 1, outSec: 4 }]]));
    expect(p).toEqual([{ shotId: "sh2", assetId: "r", filmSec: 3, srcStartSec: 1.5, srcEndSec: 4 }]);
    expect(placementRanges(p)).toEqual([{ startSec: 3, endSec: 5.5 }]);
    // the duck under the voice is fully down when the first word starts (the existing VO ducking)
    expect(speechDuckRanges(placementRanges(p))[0]).toMatchObject({ startSec: 3, endSec: 5.5, why: "speech" });
  });
  it("a dissolve overlaps the entry before: the voice starts where the entry starts on the film", () => {
    const cut = edl([e("sh1", 0, 3), e("sh2", 0, 2, { cutIn: "dissolve", cutInSec: 0.5 })]);
    expect(voicePlacements(cut, new Map([["sh2", { assetId: "r", inSec: 0, outSec: 2 }]]))[0]!.filmSec).toBe(2.5);
  });
  it("speed-changed and flash entries carry no voice", () => {
    const cut = edl([e("sh1", 0, 1, { kind: "cold_open" }), e("sh1", 0, 2, { speed: 2 })]);
    expect(voicePlacements(cut, new Map([["sh1", { assetId: "r", inSec: 0, outSec: 2 }]]))).toEqual([]);
  });
});

describe("buildVoiceTrack (ffmpeg, test tones)", () => {
  it.skipIf(!ff)("lays each slice at its film time, silence elsewhere, the whole film long", async () => {
    const tone = wav("sine=frequency=440:sample_rate=48000", 4);
    const track = await buildVoiceTrack([{ shotId: "sh2", assetId: "r", filmSec: 2, srcStartSec: 0.5, srcEndSec: 2 }], new Map([["r", tone]]), 5);
    expect(durOf(track)).toBeCloseTo(5, 1);
    expect(rms(track, 0.2, 1.8)).toBeLessThan(0.001); // silence before the shot
    expect(rms(track, 2.2, 3.3)).toBeGreaterThan(0.05); // the voice under it (ffmpeg's sine is at 1/8 amplitude: rms ~0.088)
    expect(rms(track, 3.7, 4.9)).toBeLessThan(0.001); // silence after the line
  }, 60_000);
});
