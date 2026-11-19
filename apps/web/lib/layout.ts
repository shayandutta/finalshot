import type { ApiNode } from "./types";
import { NODE_META } from "./nodeMeta";

export const NODE_WIDTH = 260;
const LANE_GAP = 340;
const ROW_GAP = 250;

/**
 * Auto-layout left -> right: one column (lane) per stage, nodes stacked in
 * creation order inside their lane. Characters come before locations.
 */
export function autoLayout(nodes: ApiNode[]): Map<string, { x: number; y: number }> {
  const rows = new Map<number, number>();
  const sorted = [...nodes].sort(
    (a, b) =>
      NODE_META[a.type].lane - NODE_META[b.type].lane ||
      Number(a.type === "location_ref") - Number(b.type === "location_ref") ||
      a.createdAt.localeCompare(b.createdAt),
  );
  const positions = new Map<string, { x: number; y: number }>();
  for (const n of sorted) {
    const lane = NODE_META[n.type].lane;
    const row = rows.get(lane) ?? 0;
    positions.set(n.id, { x: lane * LANE_GAP, y: row * ROW_GAP });
    rows.set(lane, row + 1);
  }
  return positions;
}
