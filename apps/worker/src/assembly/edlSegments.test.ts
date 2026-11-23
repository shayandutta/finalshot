import { describe, expect, it } from "vitest";
import { entryFrames } from "./edl";
import { edlSegments } from "./finish";

/**
 * Desert Sunset (2026-11-22, job records): the editor cut the 30 s of clips to 559 frames at 24 fps, but the
 * finisher was sent segments from the FULL clips (~720 frames), hit "mismatch: leave timing alone" and never
 * smoothed the 16 fps clips (measured: 16 unique frames per second of the cut film). Segments come from the EDL.
 */
const desertSunsetEdl = {
  fadeOutSec: 0.8,
  look: { heroShotId: "sh4", grade: "none", grain: 0 },
  filmSec: 23.29166666666667,
  entries: [
    { shotId: "sh1", inSec: 0, outSec: 2.0417 }, { shotId: "sh2", inSec: 0, outSec: 2.0417 }, { shotId: "sh3", inSec: 0, outSec: 2.0417 },
    { shotId: "sh4", inSec: 0, outSec: 4.0417 }, { shotId: "sh5", inSec: 0, outSec: 3.0417 }, { shotId: "sh6", inSec: 0, outSec: 3.0417 },
    { shotId: "sh7", inSec: 1, outSec: 4.0417 }, { shotId: "sh8", inSec: 0, outSec: 4 },
  ],
};

describe("finish segments follow the editor's cut", () => {
  it("sum to the cut film's frame count (559, measured with ffprobe) with each clip's own fps", () => {
    const segs = edlSegments(desertSunsetEdl as never, new Map(Object.entries({ sh1: 16, sh2: 16, sh3: 16, sh4: 16, sh5: 16, sh6: 16, sh7: 16, sh8: 16 })));
    expect(segs.reduce((n, s) => n + s.frames, 0)).toBe(559);
    expect(segs[0]).toEqual({ frames: 49, srcFps: 16, srcFrames: 33 });
    expect(segs[6]).toEqual({ frames: 73, srcFps: 16, srcFrames: 49 });
  });
  it("an entry whose clip fps is unknown -> null (the caller keeps the old path, the finisher leaves timing alone)", () => {
    expect(edlSegments(desertSunsetEdl as never, new Map([["sh1", 16]]))).toBeNull();
  });
});

describe("finish segments with transitions and speed changes", () => {
  const fps = new Map(Object.entries({ a: 16, b: 16, c: 16 }));
  const edl = {
    fadeOutSec: 0, look: { heroShotId: "b", grade: "none", grain: 0 }, filmSec: 0,
    entries: [
      { shotId: "a", inSec: 0, outSec: 3, cutIn: "fade_in", cutInSec: 0.5 },
      { shotId: "b", inSec: 0, outSec: 2, cutIn: "dissolve", cutInSec: 0.5, speed: 0.5 },
      { shotId: "c", inSec: 1, outSec: 4, cutIn: "whip_pan", cutInSec: 0.3 },
    ],
  };
  it("each overlap is its own 24 fps segment and the sum is the cut film (overlaps were double-counted before)", () => {
    const segs = edlSegments(edl as never, fps)!;
    expect(segs.reduce((n, s) => n + s.frames, 0)).toBe(entryFrames(edl as never).total);
    expect(segs).toEqual([
      { frames: 72 - 12, srcFps: 16, srcFrames: 48 }, // a: 3 s, its last 12 frames are the dissolve
      { frames: 12, srcFps: 24, srcFrames: 12 }, // the dissolve: two shots on screen, never interpolated across
      { frames: 96 - 12 - 7, srcFps: 16, srcFrames: 32, speed: 0.5, offset: 12 }, // b: 2 s at half speed = 96 frames
      { frames: 7, srcFps: 24, srcFrames: 7 }, // the whip
      { frames: 72 - 7, srcFps: 16, srcFrames: 48, offset: 7 },
    ]);
  });
  it("transitions longer than a shot -> null (the finisher leaves timing alone)", () => {
    const short = { ...edl, entries: [edl.entries[0], { ...edl.entries[1], outSec: 0.25, speed: undefined }, edl.entries[2]] };
    expect(edlSegments(short as never, fps)).toBeNull();
  });
});
