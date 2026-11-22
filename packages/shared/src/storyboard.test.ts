import { describe, expect, it } from "vitest";
import { checkShotList, ShotListSchema, type ShotList } from "./shotList";
import { addLocation, keyframeGateReason, storyboardView } from "./storyboard";

const plan = (): ShotList => ShotListSchema.parse({
  title: "Harbour",
  locations: [{ id: "l1", name: "Harbour wall", description: "A stone harbour wall at dusk.", light: "Blue dusk, harbour lamps warm." }],
  shots: [1, 2, 3].map((i) => ({ id: `s${i}`, order: i, characterIds: [], locationId: "l1", camera: i === 2 ? "close" : "wide", angle: i === 3 ? "high" : "eye_level", firstFrame: `Frame ${i}.`, action: `The tide moves ${i}.`, durationSec: 5 })),
});

describe("storyboard gate: no shot video without an approved keyframe", () => {
  it("blocks a shot video whose keyframe is not approved (null or false)", () => {
    expect(keyframeGateReason("shot_video", [{ type: "shot_keyframe", approved: null }])).toMatch(/approve/);
    expect(keyframeGateReason("shot_video", [{ type: "shot_keyframe", approved: false }])).toMatch(/approve/);
    expect(keyframeGateReason("shot_video", [{ type: "shot_keyframe", approved: true }])).toBeNull();
  });
  it("only gates shot videos", () => {
    expect(keyframeGateReason("shot_keyframe", [{ type: "location_ref", approved: null }])).toBeNull();
    expect(keyframeGateReason("final_film", [{ type: "shot_video", approved: null }])).toBeNull();
  });
});

describe("storyboardView", () => {
  const nodes = [
    { id: "k1", type: "shot_keyframe", status: "succeeded", approved: true, outputKey: "a.png", planKey: "s1" },
    { id: "v1", type: "shot_video", status: "idle", outputKey: null, planKey: "s1" },
    { id: "k2", type: "shot_keyframe", status: "succeeded", approved: null, outputKey: "b.png", planKey: "s2" },
    { id: "v2", type: "shot_video", status: "idle", outputKey: null, planKey: "s2" },
    // approved earlier, but its image went stale after an edit: not approved until redone
    { id: "k3", type: "shot_keyframe", status: "stale", approved: true, outputKey: "c.png", planKey: "s3" },
    { id: "v3", type: "shot_video", status: "idle", outputKey: null, planKey: "s3" },
  ];
  it("maps shots to their nodes and counts what Animate would start", () => {
    const v = storyboardView(plan(), nodes);
    expect(v.shots.map((s) => [s.shotId, s.approved, s.canApprove, s.animatable])).toEqual([["s1", true, false, true], ["s2", false, true, false], ["s3", false, false, false]]);
    expect(v.approved).toBe(1);
    expect(v.animatable).toBe(1);
    expect(v.anyInFlight).toBe(false);
  });
  it("a keyframe being made cannot be redone; a running video is not animatable again", () => {
    const v = storyboardView(plan(), nodes.map((n) => (n.id === "k2" ? { ...n, status: "running" } : n.id === "v1" ? { ...n, status: "queued" } : n)));
    expect(v.shots[1]!.canRedo).toBe(false);
    expect(v.shots[1]!.working).toBe(true);
    expect(v.shots[0]!.animatable).toBe(false);
    expect(v.anyInFlight).toBe(true);
  });
});

describe("addLocation", () => {
  it("adds a place with a fresh id and moves the shot there; the plan stays valid", () => {
    const { plan: next, locationId } = addLocation(plan(), { name: "Lighthouse: top", description: "The lamp room of a lighthouse.", light: "Night, the lamp turning." }, "s2");
    expect(locationId).toBe("l2");
    expect(next.locations.at(-1)).toEqual({ id: "l2", name: "Lighthouse  top", description: "The lamp room of a lighthouse.", light: "Night, the lamp turning." });
    expect(next.shots.find((s) => s.id === "s2")!.locationId).toBe("l2");
    expect(checkShotList(ShotListSchema.parse(next))).toEqual([]);
  });
  it("never reuses an id", () => {
    const p = plan();
    p.locations.push({ id: "l2", name: "Quay", description: "A quay." });
    expect(addLocation(p, { name: "Boat", description: "A small boat." }).locationId).toBe("l3");
  });
  it("rejects an empty name", () => {
    expect(() => addLocation(plan(), { name: " ", description: "x" })).toThrow();
  });
});
