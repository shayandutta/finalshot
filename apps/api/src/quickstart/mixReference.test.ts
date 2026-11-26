import { describe, expect, it } from "vitest";
import { FAL_MIX_ID, KLING_VALUE_MODEL, klingSeconds, klingUsd, SEEDANCE_REFERENCE_MODEL, type KlingModel } from "@frameloop/providers";
import { seedanceUsd, ShotListSchema } from "@frameloop/shared";
import { falClipsUsd } from "./estimate";
import { refMediaParam } from "./quickstart.service";

/**
 * Leftovers L1 item 7 (Shayan 2026-11-26): under "best value" (fal:mix), a premium shot (hero / real hit / impossible
 * element) that carries the user's motion reference VIDEO gets params.refMedia (the mix then sends it to Seedance
 * reference-to-video); every other shot gets none (params and hash unchanged). The plan estimate prices it there,
 * including the reference video seconds. Pure, no DB, $0.
 */
const looks = { face: "f", hair: "h", build: "b", outfit: "o", footwear: "w" };
const plan = (refVideo?: boolean) => ShotListSchema.parse({
  title: "Bag", characters: [{ id: "c1", name: "Mira", description: "A fictional boxer.", appearance: looks }], subjects: [],
  locations: [{ id: "l1", name: "Gym", description: "A small boxing gym." }],
  beats: [{ id: "b1", kind: "hook", text: "x", importance: 1 }],
  shots: [
    { id: "sh1", order: 1, beatId: "b1", characterIds: ["c1"], locationId: "l1", camera: "medium", firstFrame: "Mira at the bag.", action: "Mira throws a punch.", durationSec: 5, spec: { contact: { what: "her glove meets the bag", hit: "punch" } } },
    { id: "sh2", order: 2, beatId: "b1", characterIds: ["c1"], locationId: "l1", camera: "wide", firstFrame: "The gym.", action: "Mira walks to the ropes.", durationSec: 5 },
  ],
  specVersion: 2,
  ...(refVideo ? { refVideo: { assetId: "vid-1", role: "motion", segments: [{ shotId: "sh1", inSec: 1, outSec: 4 }, { shotId: "sh2", inSec: 4, outSec: 7 }] } } : {}),
});

describe("fal:mix: premium shots with the user's motion reference go to reference-to-video", () => {
  it("graph: refMedia only on the premium shot that has a reference video segment; the value shot gets none", () => {
    const p = plan(true);
    expect(refMediaParam(p, p.shots[0]!, FAL_MIX_ID)).toEqual({ videos: [{ assetId: "vid-1", role: "motion", inSec: 1, outSec: 4 }] });
    expect(refMediaParam(p, p.shots[1]!, FAL_MIX_ID)).toBeUndefined(); // a Kling shot: Kling takes no reference video
    const none = plan(false);
    expect(refMediaParam(none, none.shots[0]!, FAL_MIX_ID)).toBeUndefined(); // no upload: image-to-video as before
    // other models unchanged: r2v gets every shot's media, i2v / Kling none
    expect(refMediaParam(p, p.shots[1]!, `fal:${SEEDANCE_REFERENCE_MODEL}`)).toEqual({ videos: [{ assetId: "vid-1", role: "motion", inSec: 4, outSec: 7 }] });
    expect(refMediaParam(p, p.shots[0]!, "fal:bytedance/seedance-2.0/image-to-video")).toBeUndefined();
  });

  it("estimate: that shot on reference-to-video with its 3 reference seconds billed; the rest unchanged", () => {
    const kling = klingUsd(KLING_VALUE_MODEL, klingSeconds(KLING_VALUE_MODEL as KlingModel, 5));
    expect(falClipsUsd(plan(true), "16:9", "mix", {})).toBeCloseTo(seedanceUsd(SEEDANCE_REFERENCE_MODEL, 1280, 720, 5, { inputVideoSec: 3 }) + kling, 4);
    // without the upload the real hit stays on Seedance image-to-video (no input video seconds)
    expect(falClipsUsd(plan(false), "16:9", "mix", {})).toBeCloseTo(seedanceUsd("bytedance/seedance-2.0/image-to-video", 1280, 720, 5) + kling, 4);
  });
});
