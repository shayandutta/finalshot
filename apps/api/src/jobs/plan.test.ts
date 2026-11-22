import { describe, expect, it } from "vitest";
import type { Node } from "@frameloop/db";
import { planNode } from "./plan";

/** Part D storyboard gate in the pure job planner: no shot video job without an approved keyframe. */
const node = (over: Partial<Node>): Node => ({ id: "n", projectId: "p", type: "shot_video", params: {}, provider: "mock", modelId: "mock:video", seed: 1, status: "idle", outputKey: null, outputHash: null, version: 1, fixRounds: 0, previewKey: null, planKey: "s1", approved: null, createdAt: new Date(), updatedAt: new Date(), ...over }) as Node;

describe("planNode storyboard gate", () => {
  const kf = (approved: boolean | null) => node({ id: "k", type: "shot_keyframe", status: "succeeded", outputKey: "k.png", outputHash: "h", approved });
  it("blocks a video whose keyframe is not approved", () => {
    expect(planNode({ node: node({}), hash: "v", parents: [kf(null)] })).toMatchObject({ kind: "blocked", reason: expect.stringMatching(/approve/) });
  });
  it("runs it once the keyframe is approved", () => {
    expect(planNode({ node: node({}), hash: "v", parents: [kf(true)] })).toEqual({ kind: "run" });
  });
  it("a current video output is still reused (no job, nothing to gate)", () => {
    expect(planNode({ node: node({ outputHash: "v", status: "succeeded" }), hash: "v", parents: [kf(null)] })).toEqual({ kind: "reuse" });
  });
});
