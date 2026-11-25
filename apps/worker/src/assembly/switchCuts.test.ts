/**
 * WORKFLOWS_PLAN Phase 5 DoD: the EDL for each switch style, the flash length, and the fallback when the bridge is
 * missing (bridges off, or the bridge failed its check). $0: pure EDL + one tiny ffmpeg render on test patterns.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { buildEdl, SWITCH_CUT_FRAMES, switchCutColour, transitionInto, type ClipMeasure, type ShotPlan } from "./edl";
import { structureOf } from "./processor";
import { TRANSITION_BRIDGE_MAX_SEC } from "@frameloop/shared";

const clip = (): ClipMeasure => ({ fps: 16, ssim: Array.from({ length: 81 }, (_, i) => 0.98 - (0.4 * i) / 80), motion: Array.from({ length: 81 }, (_, i) => (i === 0 ? 0 : 1)) });
const film = (out: ShotPlan["transitionOut"]) => [
  { id: "a1", plannedSec: 3, clipSec: 81 / 16, measure: clip() },
  { id: "a2", plannedSec: 3, clipSec: 81 / 16, measure: clip(), ...(out ? { transitionOut: out } : {}) },
  { id: "b1", plannedSec: 4, clipSec: 81 / 16, measure: clip() },
  { id: "b2", plannedSec: 4, clipSec: 81 / 16, measure: clip(), payoff: true },
];
const cutInto = (edl: ReturnType<typeof buildEdl>, id: string) => edl.entries.find((e) => e.shotId === id && !e.kind)!;

describe("switch cuts in the EDL", () => {
  it("snap_flash -> a flash cut into world B (no overlap: the length stays on the plan)", () => {
    const edl = buildEdl(film("snap_flash"));
    expect(cutInto(edl, "b1").cutIn).toBe("flash");
    expect(cutInto(edl, "b1").reason).toMatch(/snap flash/);
    expect(transitionInto(film("snap_flash"), 2).frames).toBe(0);
    expect(edl.filmSec).toBe(buildEdl(film(undefined)).filmSec);
  });
  it("blink -> a dark dip; whip_pan -> the whip; phone_portal -> a hard cut after its push-in", () => {
    expect(cutInto(buildEdl(film("blink")), "b1").cutIn).toBe("dip");
    expect(cutInto(buildEdl(film("whip_pan")), "b1").cutIn).toBe("whip_pan");
    expect(cutInto(buildEdl(film("phone_portal")), "b1").cutIn).toBe("hard");
  });
  it("only the cut into world B is a switch: the other cuts stay hard", () => {
    const edl = buildEdl(film("snap_flash"));
    expect(cutInto(edl, "a2").cutIn).toBe("hard");
    expect(cutInto(edl, "b2").cutIn).toBe("hard");
  });
  it("the flash: a few frames out and in (2 + 3 at 24 fps ~ 0.2 s), white; the dip is black", () => {
    expect(SWITCH_CUT_FRAMES.out + SWITCH_CUT_FRAMES.in).toBeGreaterThanOrEqual(4);
    expect(SWITCH_CUT_FRAMES.out + SWITCH_CUT_FRAMES.in).toBeLessThanOrEqual(6);
    expect(switchCutColour("flash")).toBe("white");
    expect(switchCutColour("dip")).toBe("black");
  });
});

describe("world_swap: the bridge, and the fallback when it is missing", () => {
  it("with the bridge: the bridge clip sits between the worlds, capped at 2 s on a transition film", () => {
    const edl = buildEdl(film("world_swap"), {}, { bridges: new Map([["a2", { clip: 4, sec: 4 }]]), switchFallback: "flash", bridgeMaxSec: TRANSITION_BRIDGE_MAX_SEC });
    const bridge = edl.entries.find((e) => e.kind === "bridge")!;
    expect(bridge.shotId).toBe("a2>b1");
    expect(bridge.outSec - bridge.inSec).toBe(2);
    expect(cutInto(edl, "b1").cutIn).toBe("hard");
  });
  it("without the bridge on a transition film: the snap flash (the edit-side fallback, $0)", () => {
    const edl = buildEdl(film("world_swap"), {}, { switchFallback: "flash" });
    expect(cutInto(edl, "b1").cutIn).toBe("flash");
    expect(cutInto(edl, "b1").reason).toMatch(/switch fallback: snap flash; world swap bridge not made \(bridges off or failed\): flash cut/);
  });
  it("other films keep their old behaviour: a missing world-swap bridge is a hard cut, a bridge up to 4 s", () => {
    expect(cutInto(buildEdl(film("world_swap")), "b1").cutIn).toBe("hard");
    const edl = buildEdl(film("world_swap"), {}, { bridges: new Map([["a2", { clip: 4, sec: 4 }]]) });
    const b = edl.entries.find((e) => e.kind === "bridge")!;
    expect(b.outSec - b.inSec).toBe(4);
  });
  it("structureOf turns the fallback + the short bridge on for transition plans only", () => {
    expect(structureOf({ style: "transition" }, ["a1"])).toMatchObject({ switchFallback: "flash", bridgeMaxSec: TRANSITION_BRIDGE_MAX_SEC });
    expect(structureOf({ style: "default" }, ["a1"]).switchFallback).toBeUndefined();
    expect(structureOf(null, ["a1"]).switchFallback).toBeUndefined();
  });
});

describe("the flash renders (ffmpeg, test patterns: no model, $0)", () => {
  const ff = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
  it.skipIf(!ff)("the frame on the cut is near white for a flash, near black for a dip", async () => {
    const { cutFilm } = await import("./editor");
    const pattern = (colour: string) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=${colour}:s=320x180:r=16:d=3`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-f", "mp4", "-movflags", "frag_keyframe+empty_moov", "pipe:1"], { maxBuffer: 1 << 24 });
    const clips = [pattern("0x336699"), pattern("0x996633")];
    const luma = (mp4: Buffer, sec: number) => {
      const raw = execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-ss", sec.toFixed(4), "-i", "pipe:0", "-frames:v", "1", "-vf", "scale=1:1,format=gray", "-f", "rawvideo", "pipe:1"], { input: mp4 });
      return raw[0]!;
    };
    for (const [cut, bright] of [["flash", true], ["dip", false]] as const) {
      const edl = { entries: [
        { shotId: "a", clip: 0, inSec: 0, outSec: 2, cutIn: "fade_in" as const, cutInSec: 0, reason: "" },
        { shotId: "b", clip: 1, inSec: 0, outSec: 2, cutIn: cut, reason: "" },
      ], fadeOutSec: 0, look: { heroShotId: "a", grade: "none", grain: 0 }, plannedSec: 4, filmSec: 4, shortSec: 0 } as never;
      const out = await cutFilm(clips, edl, { size: { width: 320, height: 180 }, grade: false, hasAudio: [false, false] } as never);
      const atCut = luma(out, 2.0), mid = luma(out, 1.0);
      if (bright) expect(atCut).toBeGreaterThan(200); else expect(atCut).toBeLessThan(40);
      expect(Math.abs(mid - atCut)).toBeGreaterThan(40);
    }
  }, 60_000);
});
