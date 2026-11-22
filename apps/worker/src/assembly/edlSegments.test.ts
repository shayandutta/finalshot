import { describe, expect, it } from "vitest";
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
