import { downstream, type DagEdge } from "@frameloop/shared";
import type { Edge } from "@xyflow/react";
import { autoLayout } from "@/lib/layout";
import type { ApiProject } from "@/lib/types";
import type { FrameNodeType } from "./FrameNode";

/** The selected node plus everything upstream and downstream of it. */
function selectedPath(edges: DagEdge[], id: string | null): Set<string> | null {
  if (!id) return null;
  const reversed = edges.map((e) => ({ from: e.to, to: e.from }));
  return new Set([id, ...downstream(edges, id), ...downstream(reversed, id)]);
}

/**
 * API project -> React Flow nodes/edges. Keeps positions and measured sizes
 * the user already has (dragging survives live updates); new nodes get the
 * auto-layout position.
 */
export function toFlow(project: ApiProject, prev: FrameNodeType[], selectedId: string | null) {
  const dagEdges = project.edges.map((e) => ({ from: e.fromNodeId, to: e.toNodeId }));
  const path = selectedPath(dagEdges, selectedId);
  const layout = autoLayout(project.nodes);
  const prevById = new Map(prev.map((n) => [n.id, n]));

  const nodes: FrameNodeType[] = project.nodes.map((node) => {
    const old = prevById.get(node.id);
    return {
      id: node.id,
      type: "frame",
      position: old?.position ?? layout.get(node.id)!,
      measured: old?.measured,
      selected: node.id === selectedId,
      data: { node, dimmed: path !== null && !path.has(node.id) },
    };
  });

  const status = new Map(project.nodes.map((n) => [n.id, n.status]));
  const edges: Edge[] = project.edges.map((e) => {
    const onPath = path === null || (path.has(e.fromNodeId) && path.has(e.toNodeId));
    const live = status.get(e.toNodeId) === "running";
    return {
      id: e.id,
      source: e.fromNodeId,
      target: e.toNodeId,
      animated: live,
      className: [onPath ? "" : "dimmed", live ? "live" : ""].join(" "),
    };
  });
  return { nodes, edges };
}
