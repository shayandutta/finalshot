import { createHash } from "node:crypto";
import type { NodeType } from "@frameloop/shared";

/** Two colours derived from prompt + seed: same input, same picture. */
export function colours(prompt: string, seed: number): [string, string] {
  const h = createHash("sha256").update(`${seed}:${prompt}`).digest("hex");
  return [`0x${h.slice(0, 6)}`, `0x${h.slice(6, 12)}`];
}

/**
 * Simple shapes so node types are easy to tell apart without text:
 * character sheet = three panels (front/side/back), location = horizon band,
 * keyframe = framed centre box.
 */
export function shapeFilter(type: NodeType, w: number, h: number): string {
  switch (type) {
    case "character_sheet": {
      const pw = Math.floor(w / 3);
      return [0, 1, 2]
        .map((i) => `drawbox=x=${i * pw + 20}:y=40:w=${pw - 40}:h=${h - 80}:color=white@0.35:t=4`)
        .join(",");
    }
    case "location_ref":
      return `drawbox=x=0:y=${Math.floor(h * 0.6)}:w=${w}:h=${Math.floor(h * 0.4)}:color=black@0.35:t=fill`;
    default:
      return `drawgrid=w=${Math.floor(w / 3)}:h=${Math.floor(h / 3)}:t=2:c=white@0.25,drawbox=x=${Math.floor(w / 3)}:y=${Math.floor(h / 3)}:w=${Math.floor(w / 3)}:h=${Math.floor(h / 3)}:color=white@0.5:t=6`;
  }
}
