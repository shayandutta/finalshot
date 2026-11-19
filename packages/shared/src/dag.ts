/**
 * Pure graph helpers for the canvas DAG (SPEC §5.2).
 * Nodes are identified by string ids; edges point parent -> child.
 * Nothing here touches the database, so it is easy to test.
 */

export interface DagEdge {
  from: string;
  to: string;
}

export class CycleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CycleError";
  }
}

/** child ids for every node that has outgoing edges */
export function childrenOf(edges: readonly DagEdge[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const e of edges) {
    const list = map.get(e.from) ?? [];
    list.push(e.to);
    map.set(e.from, list);
  }
  return map;
}

/** parent ids for every node that has incoming edges */
export function parentsOf(edges: readonly DagEdge[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const e of edges) {
    const list = map.get(e.to) ?? [];
    list.push(e.from);
    map.set(e.to, list);
  }
  return map;
}

/** DFS: can we walk forward from `from` and arrive at `to`? */
export function canReach(edges: readonly DagEdge[], from: string, to: string): boolean {
  const children = childrenOf(edges);
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const c of children.get(id) ?? []) stack.push(c);
  }
  return false;
}

/**
 * Returns a new edge list with `edge` added.
 * Adding from->to creates a cycle exactly when `to` can already reach `from`.
 */
export function addEdge(edges: readonly DagEdge[], edge: DagEdge): DagEdge[] {
  if (edge.from === edge.to) throw new CycleError(`a node cannot connect to itself (${edge.from})`);
  if (edges.some((e) => e.from === edge.from && e.to === edge.to)) {
    throw new Error(`edge ${edge.from} -> ${edge.to} already exists`);
  }
  if (canReach(edges, edge.to, edge.from)) {
    throw new CycleError(`edge ${edge.from} -> ${edge.to} would create a cycle`);
  }
  return [...edges, edge];
}

/**
 * Kahn's algorithm. Repeatedly take nodes with no remaining parents.
 * If some nodes never reach zero parents, they sit on a cycle.
 * Ties keep the order of `nodes`, so the result is deterministic.
 */
export function topoOrder(nodes: readonly string[], edges: readonly DagEdge[]): string[] {
  const known = new Set(nodes);
  const indegree = new Map<string, number>(nodes.map((n) => [n, 0]));
  for (const e of edges) {
    if (!known.has(e.from) || !known.has(e.to)) {
      throw new Error(`edge ${e.from} -> ${e.to} references an unknown node`);
    }
    indegree.set(e.to, indegree.get(e.to)! + 1);
  }

  const children = childrenOf(edges);
  const queue = nodes.filter((n) => indegree.get(n) === 0);
  const order: string[] = [];

  while (queue.length > 0) {
    const id = queue.shift()!;
    order.push(id);
    for (const c of children.get(id) ?? []) {
      const left = indegree.get(c)! - 1;
      indegree.set(c, left);
      if (left === 0) queue.push(c);
    }
  }

  if (order.length !== nodes.length) throw new CycleError("graph contains a cycle");
  return order;
}

/** Every node reachable by following edges forward from nodeId (nodeId itself excluded). */
export function downstream(edges: readonly DagEdge[], nodeId: string): Set<string> {
  const children = childrenOf(edges);
  const result = new Set<string>();
  const stack = [...(children.get(nodeId) ?? [])];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (result.has(id)) continue;
    result.add(id);
    for (const c of children.get(id) ?? []) stack.push(c);
  }
  return result;
}

/**
 * Stale nodes that can run right now: every parent is already done.
 * These can all be queued in parallel.
 */
export function readyNodes(
  edges: readonly DagEdge[],
  staleSet: ReadonlySet<string>,
  doneSet: ReadonlySet<string>,
): string[] {
  const parents = parentsOf(edges);
  return [...staleSet].filter((id) => (parents.get(id) ?? []).every((p) => doneSet.has(p)));
}
