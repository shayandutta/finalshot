import { describe, expect, it } from "vitest";
import { altRouteParams, parseParams, setShotPerformance, ShotListSchema, type ShotList } from "@frameloop/shared";
import { altRoutesEstimate } from "./estimate";

/** gaps #19 / #20: the graph params (altRouteParams, spread by the API's videoParams) and the plan estimate, on and off. */
const looks = { face: "f", hair: "h", build: "b", outfit: "o", footwear: "w" };
const real = { assetId: "vid1", assetKey: "uploads/u1/vid1.mp4", inSec: 0, outSec: 4 };
const plan = (): ShotList => ShotListSchema.parse({
  title: "Room to Tokyo", characters: [{ id: "c1", name: "Mira", description: "A woman.", appearance: looks }], subjects: [],
  locations: [{ id: "l1", name: "Bedroom", description: "Her bedroom." }, { id: "l2", name: "Shibuya crossing", description: "Night, neon." }],
  beats: [{ id: "b1", kind: "hook", text: "x", importance: 1 }],
  shots: [
    { spec: { realFootage: real }, durationSec: 4 },
    { spec: { transitionOut: "snap_flash" }, durationSec: 3 },
    { locationId: "l2", durationSec: 5 },
    { locationId: "l2", durationSec: 4 },
  ].map((s, i) => ({ id: `s${i + 1}`, order: i + 1, beatId: "b1", characterIds: ["c1"], locationId: "l1", camera: "medium", firstFrame: "Mira.", action: "She talks.", ...s })),
  voiceTrack: { assetId: "vid1", source: "world_a", offsetSec: 0 },
});

describe("altRouteParams (gaps #19 / #20)", () => {
  it("off (default): no worldEdit / performance key on any shot, even with a performance clip on the card", () => {
    const p = setShotPerformance(plan(), "s2", { assetId: "perf", assetKey: "uploads/u1/perf.mp4", inSec: 0, outSec: 3, part: "face" });
    for (const s of p.shots) expect(altRouteParams(p, s.id, {})).toEqual({});
  });
  it("WORLD_EDIT=1: world-B shots carry their real segment (kept by the node schema); world A does not", () => {
    const env = { WORLD_EDIT: "1" };
    const p = plan();
    const v3 = { motionPrompt: "x", durationSec: 5, ...altRouteParams(p, "s3", env) };
    expect(v3.worldEdit).toEqual({ assetId: "vid1", assetKey: "uploads/u1/vid1.mp4", inSec: 7, outSec: 12, place: "Shibuya crossing: Night, neon." });
    expect(parseParams("shot_video", v3).worldEdit).toEqual(v3.worldEdit);
    expect(altRouteParams(p, "s2", env)).toEqual({});
  });
  it("PERFORMANCE_TRANSFER=1: the shot's clip goes on its node; a world-edit shot never also gets one", () => {
    const env = { PERFORMANCE_TRANSFER: "1", WORLD_EDIT: "1" };
    const clip = { assetId: "perf", assetKey: "uploads/u1/perf.mp4", inSec: 0, outSec: 3, part: "face" as const };
    const p = setShotPerformance(setShotPerformance(plan(), "s2", clip), "s3", clip);
    expect(altRouteParams(p, "s2", env).performance).toEqual(clip);
    const v3 = altRouteParams(p, "s3", env);
    expect(v3).toHaveProperty("worldEdit");
    expect(v3).not.toHaveProperty("performance");
  });
});

describe("altRoutesEstimate (gaps #19 / #20)", () => {
  it("$0 without FAL_KEY or with the flags off", () => {
    expect(altRoutesEstimate(plan(), { WORLD_EDIT: "1" }).usd).toBe(0);
    expect(altRoutesEstimate(plan(), { FAL_KEY: "k" }).usd).toBe(0);
  });
  it("prices world-edit seconds at $0.168 and performance seconds at $0.126", () => {
    const clip = { assetId: "perf", assetKey: "uploads/u1/perf.mp4", inSec: 0, outSec: 3, part: "body" as const };
    const p = setShotPerformance(plan(), "s2", clip);
    const r = altRoutesEstimate(p, { FAL_KEY: "k", WORLD_EDIT: "1", PERFORMANCE_TRANSFER: "1" });
    expect(r.worldEditShots).toBe(2);
    expect(r.performanceShots).toBe(1);
    expect(r.usd).toBeCloseTo((5 + 4) * 0.168 + 3 * 0.126, 4);
  });
});
