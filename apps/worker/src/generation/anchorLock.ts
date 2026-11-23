import type { Node } from "@frameloop/db";

/**
 * Portal film (Shayan 2026-11-23): the shot after a world swap keeps the anchor object (a door) and the person exactly
 * where they are, so its keyframe is made by EDITING the previous shot's keyframe. The API adds the graph edge
 * previous shot_keyframe -> this shot_keyframe (syncAnchorEdges), so this keyframe waits for that one; the worker sends
 * its image as Image 1 with the edit instruction (anchorEditLine) and the judge compares the two (anchorLock).
 * Graph-derived, never a param: params are hashed. Pure.
 */
export function anchorParent<N extends Pick<Node, "type" | "status" | "outputKey">>(nodeType: string, parents: N[]): N | undefined {
  if (nodeType !== "shot_keyframe") return undefined;
  return parents.find((p) => p.type === "shot_keyframe" && p.status === "succeeded" && !!p.outputKey);
}
