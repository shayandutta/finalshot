/** WORKFLOWS_PLAN Phase 6d: cutting the user's real video, on a locally made test video (no person, no model, $0). */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { pickSegments } from "@frameloop/shared";
import { measureReal, realFrame, realSegment } from "./realFootage";

const ff = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
/** 6 s: blue for 2 s then orange (a scene cut at 2 s); a tone with a 0.6 s pause at 3.7-4.3 s ("a sentence end"). */
const testVideo = () => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error",
  "-f", "lavfi", "-i", "color=c=0x2255cc:s=320x180:r=24:d=2", "-f", "lavfi", "-i", "color=c=0xdd8833:s=320x180:r=24:d=4",
  "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=6",
  "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v];[2:a]volume='if(between(t,3.7,4.3),0,1)':eval=frame[a]",
  "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-f", "mp4", "-movflags", "frag_keyframe+empty_moov", "pipe:1"], { maxBuffer: 1 << 25 });
const probe = (b: Buffer, entry: string) => execFileSync("ffprobe", ["-v", "error", "-show_entries", entry, "-of", "csv=p=0", "-i", "pipe:0"], { input: b }).toString().trim();

describe.skipIf(!ff)("real footage (ffmpeg on a test pattern)", () => {
  it("finds the scene cut and the pause; the opening ends on one of them, never mid-tone", async () => {
    const v = testVideo();
    const m = await measureReal(v);
    expect(m.durationSec).toBeCloseTo(6, 0);
    expect(m.sceneCuts.some((c) => Math.abs(c - 2) < 0.2)).toBe(true);
    expect(m.silences.some((s) => s.startSec > 3.5 && s.endSec < 4.6)).toBe(true);
    const seg = pickSegments(m, { openingSec: 4 }).opening!;
    expect(seg.outSec).toBeGreaterThan(3.6);
    expect(seg.outSec).toBeLessThan(4.4); // the middle of the pause, not inside the tone
  }, 60_000);
  it("the segment keeps its own sound and length; the frame is the segment's last one (orange)", async () => {
    const v = testVideo();
    const seg = await realSegment(v, 2.5, 4);
    expect(Number(probe(seg, "format=duration"))).toBeCloseTo(1.5, 1);
    expect(probe(seg, "stream=codec_type")).toMatch(/audio/);
    const png = await realFrame(v, 4);
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    const rgb = execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { input: png });
    expect(rgb[0]!).toBeGreaterThan(rgb[2]!); // orange, not the blue before the cut
  }, 60_000);
});
