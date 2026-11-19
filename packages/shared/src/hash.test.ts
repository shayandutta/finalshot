import { describe, expect, it } from "vitest";
import type { DagEdge } from "./dag";
import { currentHashes, isOutputValid, nodeHash, type HashableNode } from "./hash";

const base = { type: "shot_keyframe", params: { action: "runs", camera: "wide" }, provider: "mock", modelId: "mock:image", seed: 42 };

describe("nodeHash", () => {
  it("is stable: same input, same hash; key order does not matter", () => {
    const a = nodeHash({ ...base, parentHashes: ["p1", "p2"] });
    const b = nodeHash({
      ...base,
      params: { camera: "wide", action: "runs" },
      parentHashes: ["p2", "p1"], // parent order does not matter either
    });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes when params, seed or a parent hash change", () => {
    const h = nodeHash({ ...base, parentHashes: ["p1"] });
    expect(nodeHash({ ...base, params: { ...base.params, camera: "close" }, parentHashes: ["p1"] })).not.toBe(h);
    expect(nodeHash({ ...base, seed: 43, parentHashes: ["p1"] })).not.toBe(h);
    expect(nodeHash({ ...base, parentHashes: ["p1-changed"] })).not.toBe(h);
  });
});

describe("currentHashes", () => {
  const node = (id: string, type: string, params: object): HashableNode => ({
    id, type, params, provider: "mock", modelId: "mock", seed: 1,
  });
  const nodes = [
    node("char", "character_sheet", { description: "red jacket" }),
    node("loc", "location_ref", { description: "rooftop" }),
    node("kf1", "shot_keyframe", { action: "jumps" }),
    node("vid1", "shot_video", { motion: "pan" }),
  ];
  const edges: DagEdge[] = [
    { from: "char", to: "kf1" },
    { from: "loc", to: "kf1" },
    { from: "kf1", to: "vid1" },
  ];

  it("changes every downstream hash when a parent changes, and nothing else", () => {
    const before = currentHashes(nodes, edges);
    const edited = nodes.map((n) => (n.id === "char" ? { ...n, params: { description: "blue jacket" } } : n));
    const after = currentHashes(edited, edges);

    expect(after.get("char")).not.toBe(before.get("char"));
    expect(after.get("kf1")).not.toBe(before.get("kf1"));
    expect(after.get("vid1")).not.toBe(before.get("vid1"));
    expect(after.get("loc")).toBe(before.get("loc")); // sibling root untouched
  });

  it("isOutputValid only when the stored hash equals the current hash", () => {
    const h = currentHashes(nodes, edges).get("vid1")!;
    expect(isOutputValid(h, h)).toBe(true);
    expect(isOutputValid("old", h)).toBe(false);
    expect(isOutputValid(null, h)).toBe(false);
  });
});
