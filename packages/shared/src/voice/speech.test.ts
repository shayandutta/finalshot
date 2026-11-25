import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizePlan, ShotListSchema, type ShotList } from "../shotList";
import { attachPerShotSpeech, klingLipSyncUsd, klingScale, lipSyncEstimateUsd, paddedAudioSec, pickLipSync, setShotSpeech, speakingShots, speakingShotSec, speechForShot, SPEAKING_KEYFRAME_LINE, SPEAKING_LINE, syncLipSyncUsd, withSpeakingLine } from "./speech";
import { ShotSpecSchema } from "../shotSpec";

const tokyo = (): ShotList => normalizePlan({ ...ShotListSchema.parse(JSON.parse(readFileSync(join(__dirname, "../../../../fixtures/llm/shotlist/transition-tokyo.json"), "utf8"))), style: "transition", specVersion: 2 });
const timed = (): ShotList => { const l = tokyo(); [4, 3, 5, 4, 2, 5].forEach((d, i) => { l.shots[i]!.durationSec = d; }); return l; };

describe("lip-sync prices (fal llms.txt, 2026-11-26)", () => {
  it("Kling lipsync bills the clip in 5 s blocks, rounded up, at $0.014/s", () => {
    expect(klingLipSyncUsd(5)).toBeCloseTo(0.07, 4);
    expect(klingLipSyncUsd(3)).toBeCloseTo(0.07, 4); // 3 s bills as 5
    expect(klingLipSyncUsd(5.04)).toBeCloseTo(0.14, 4);
    expect(klingLipSyncUsd(10)).toBeCloseTo(0.14, 4);
  });
  it("Sync lipsync-2 is $3 a minute (pro 5/3 as much)", () => {
    expect(syncLipSyncUsd(12)).toBeCloseTo(0.6, 4);
    expect(syncLipSyncUsd(12, "lipsync-2-pro")).toBeCloseTo(1.0, 4);
  });
  it("the estimate picks the vendor by clip length", () => {
    expect(lipSyncEstimateUsd(5)).toBeCloseTo(0.07, 4);
    expect(lipSyncEstimateUsd(12)).toBeCloseTo(0.6, 4);
  });
});

describe("vendor pick + Kling's size rule", () => {
  it("720p and 9:16 720x1280 go to Kling as they are", () => {
    expect(pickLipSync({ width: 1280, height: 720, seconds: 5 })).toEqual({ vendor: "kling", reason: "Kling lipsync" });
    expect(pickLipSync({ width: 720, height: 1280, seconds: 5 }).scaleTo).toBeUndefined();
  });
  it("a side under 720 is scaled up first (aspect kept, even numbers)", () => {
    expect(klingScale(854, 480)).toEqual({ width: 1282, height: 720 });
    expect(pickLipSync({ width: 832, height: 480, seconds: 4 })).toMatchObject({ vendor: "kling", scaleTo: { width: 1248, height: 720 } });
    expect(klingScale(1920, 1080)).toBeUndefined();
    expect(klingScale(2560, 1440)).toEqual({ width: 1920, height: 1080 });
  });
  it("outside 2-10 s goes to Sync lipsync-2", () => {
    expect(pickLipSync({ width: 1280, height: 720, seconds: 12 }).vendor).toBe("sync");
    expect(pickLipSync({ width: 1280, height: 720, seconds: 1.5 }).vendor).toBe("sync");
  });
  it("Kling's audio is padded to 2 s", () => {
    expect(paddedAudioSec(1.4, "kling")).toBe(2);
    expect(paddedAudioSec(1.4, "sync")).toBe(1.4);
  });
});

describe("which shots speak, and which slice", () => {
  it("a shot's own recording (spec.speech) wins", () => {
    const l = setShotSpeech(timed(), "sh2", { assetId: "a1", inSec: 1, outSec: 4.2 });
    expect(speechForShot(l, "sh2")).toMatchObject({ assetId: "a1", inSec: 1, outSec: 4.2, source: "shot" });
    expect(speechForShot(l, "sh1")).toBeUndefined();
    expect(speakingShots(l)).toEqual([{ shotId: "sh2", sec: 3.2, source: "shot" }]);
  });
  it("with the film's one voice track: the slice under the talking shot (offset applied), never a voice-over line", () => {
    const l: ShotList = { ...timed(), voiceTrack: { assetId: "vt", source: "audio", offsetSec: 0.5 }, dialogue: [
      { shotId: "sh1", text: "So I'm here in my room.", startSec: 0.5, endSec: 2.5 },
      { shotId: "sh3", text: "Tokyo!", startSec: 7.5, endSec: 9, voiceOver: true },
    ] };
    expect(speechForShot(l, "sh1")).toMatchObject({ assetId: "vt", inSec: 0.5, outSec: 4.5, source: "track", text: "So I'm here in my room." });
    expect(speechForShot(l, "sh3")).toBeUndefined();
  });
});

describe("setShotSpeech (the card's Add your voice)", () => {
  it("grows the shot to the line + 0.3 s (whole seconds), turns a back view to the camera side, and removes cleanly", () => {
    const base = timed();
    base.shots[1]!.facing = "away";
    const l = setShotSpeech(base, "sh2", { assetId: "a1", inSec: 0, outSec: 4.9 });
    expect(l.shots[1]!.durationSec).toBe(6);
    expect(speakingShotSec(4.9)).toBe(6);
    expect(l.shots[1]!.facing).toBe("camera");
    expect(ShotSpecSchema.safeParse(l.shots[1]!.spec).success).toBe(true);
    const off = setShotSpeech(l, "sh2", null);
    expect((off.shots[1]!.spec as { speech?: unknown }).speech).toBeUndefined();
    expect(() => setShotSpeech(base, "nope", null)).toThrow(/no shot/);
    expect(() => setShotSpeech(base, "sh2", { assetId: "a", inSec: 2, outSec: 1 })).toThrow(/ends before/);
  });
  it("never shortens a longer shot", () => {
    const l = setShotSpeech(timed(), "sh3", { assetId: "a1", inSec: 0, outSec: 2 });
    expect(l.shots[2]!.durationSec).toBe(5);
  });
});

describe("M3: one recording per shot", () => {
  it("each shot gets its recording; a recording over two angles is split at the first shot's length", () => {
    const l = timed();
    const clips = [{ assetId: "r1", durationSec: 3 }, { assetId: "r2", durationSec: 9 }, { assetId: "r3", durationSec: 2 }, { assetId: "r4", durationSec: 3 }, { assetId: "r5", durationSec: 4 }];
    const parts = [{ clip: 0, part: 1 as const, durationSec: 4 }, { clip: 1, part: 1 as const, durationSec: 5 }, { clip: 1, part: 2 as const, durationSec: 5 }, { clip: 2, part: 1 as const, durationSec: 3 }, { clip: 3, part: 1 as const, durationSec: 4 }, { clip: 4, part: 1 as const, durationSec: 5 }];
    const out = attachPerShotSpeech(l, clips, parts);
    const sp = (id: string) => speechForShot(out, id);
    expect(sp("sh1")).toMatchObject({ assetId: "r1", inSec: 0, outSec: 3 });
    expect(sp("sh2")).toMatchObject({ assetId: "r2", inSec: 0, outSec: 5 });
    expect(sp("sh3")).toMatchObject({ assetId: "r2", inSec: 5, outSec: 9 });
    expect(sp("sh6")).toMatchObject({ assetId: "r5", inSec: 0, outSec: 4 });
  });
  it("a count mismatch changes nothing", () => {
    const l = timed();
    expect(attachPerShotSpeech(l, [{ assetId: "r1", durationSec: 3 }], [{ clip: 0, part: 1, durationSec: 4 }])).toBe(l);
  });
});

describe("the speaking prompt line", () => {
  it("clips with speech and keyframes marked speaking get it; others are unchanged", () => {
    expect(withSpeakingLine("A man at a desk.", "shot_video", { speech: { assetId: "a" } })).toBe(`A man at a desk. ${SPEAKING_LINE}`);
    expect(withSpeakingLine("A man at a desk.", "shot_keyframe", { speaking: true })).toBe(`A man at a desk. ${SPEAKING_KEYFRAME_LINE}`);
    expect(withSpeakingLine("A man at a desk.", "shot_video", {})).toBe("A man at a desk.");
    expect(withSpeakingLine("A man at a desk.", "shot_keyframe", { speech: { assetId: "a" } })).toBe("A man at a desk.");
  });
});
