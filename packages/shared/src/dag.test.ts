import { describe, expect, it } from "vitest";
import { addEdge, CycleError, downstream, readyNodes, topoOrder, type DagEdge } from "./dag";

// The canonical frameloop shape:
//   char ──> kf1 ──> vid1 ──┐
//     └────> kf2 ──> vid2 ──┴─> film
//   loc ───> kf1
const e = (from: string, to: string): DagEdge => ({ from, to });
const nodes = ["char", "loc", "kf1", "kf2", "vid1", "vid2", "film"];
const edges = [
  e("char", "kf1"), e("char", "kf2"), e("loc", "kf1"),
  e("kf1", "vid1"), e("kf2", "vid2"),
  e("vid1", "film"), e("vid2", "film"),
];

describe("addEdge", () => {
  it("adds a valid edge without mutating the input", () => {
    const next = addEdge(edges, e("loc", "kf2"));
    expect(next).toHaveLength(edges.length + 1);
    expect(edges).toHaveLength(7);
  });

  it("rejects a cycle", () => {
    expect(() => addEdge(edges, e("film", "char"))).toThrow(CycleError);
    expect(() => addEdge([e("a", "b"), e("b", "c")], e("c", "a"))).toThrow(/cycle/);
  });

  it("rejects a self loop and a duplicate", () => {
    expect(() => addEdge(edges, e("kf1", "kf1"))).toThrow(CycleError);
    expect(() => addEdge(edges, e("char", "kf1"))).toThrow(/already exists/);
  });
});

describe("topoOrder", () => {
  it("puts every parent before its children", () => {
    const order = topoOrder(nodes, edges);
    const pos = (id: string) => order.indexOf(id);
    for (const { from, to } of edges) expect(pos(from)).toBeLessThan(pos(to));
    expect(order).toHaveLength(nodes.length);
  });

  it("is deterministic (ties keep input order)", () => {
    expect(topoOrder(["a", "b", "c"], [])).toEqual(["a", "b", "c"]);
  });

  it("throws on a cycle", () => {
    expect(() => topoOrder(["a", "b"], [e("a", "b"), e("b", "a")])).toThrow(CycleError);
  });

  it("throws on an edge to an unknown node", () => {
    expect(() => topoOrder(["a"], [e("a", "zzz")])).toThrow(/unknown node/);
  });
});

describe("downstream", () => {
  it("returns everything reachable, excluding the start node", () => {
    expect(downstream(edges, "loc")).toEqual(new Set(["kf1", "vid1", "film"]));
    expect(downstream(edges, "char")).toEqual(new Set(["kf1", "kf2", "vid1", "vid2", "film"]));
  });

  it("is empty for a leaf", () => {
    expect(downstream(edges, "film").size).toBe(0);
  });
});

describe("readyNodes", () => {
  it("returns stale nodes whose parents are all done", () => {
    const stale = new Set(["kf1", "kf2", "vid1", "vid2", "film"]);
    const done = new Set(["char", "loc"]);
    expect(readyNodes(edges, stale, done).sort()).toEqual(["kf1", "kf2"]);
  });

  it("waits until every parent is done", () => {
    const stale = new Set(["film"]);
    expect(readyNodes(edges, stale, new Set(["vid1"]))).toEqual([]);
    expect(readyNodes(edges, stale, new Set(["vid1", "vid2"]))).toEqual(["film"]);
  });
});
