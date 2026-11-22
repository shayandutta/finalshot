import { checkRequiredInputs, keyframeGateReason, type NodeType } from "@frameloop/shared";
import type { Node } from "@frameloop/db";

export const IN_FLIGHT = ["queued", "running", "waiting_quota"] as const;
const inFlight = (status: string) => (IN_FLIGHT as readonly string[]).includes(status);

export type Plan =
  | { kind: "run" }
  | { kind: "reuse" } // output already matches the current hash: never pay twice
  | { kind: "active"; jobId: string } // a job for this node is already queued/running
  | { kind: "blocked"; reason: string };

/**
 * Decide what "generate this node" means right now. Pure function: the caller
 * loads the rows, this only looks at them.
 * `parentsWillBeDone` lets a batch count parents it is about to generate.
 */
export function planNode(args: {
  node: Node;
  hash: string;
  parents: Node[];
  activeJobId?: string;
  parentsWillBeDone?: ReadonlySet<string>;
}): Plan {
  const { node, hash, parents } = args;
  if (args.activeJobId) return { kind: "active", jobId: args.activeJobId };
  if (node.outputHash === hash && node.status !== "failed") return { kind: "reuse" };

  const missing = checkRequiredInputs(node.type as NodeType, parents.map((p) => p.type as NodeType));
  if (missing) return { kind: "blocked", reason: missing };
  // Part D storyboard gate: a shot video is only ever queued once its keyframe is approved
  const gate = keyframeGateReason(node.type, parents);
  if (gate) return { kind: "blocked", reason: gate };

  const notReady = parents.find((p) => p.status !== "succeeded" && !inFlight(p.status) && !args.parentsWillBeDone?.has(p.id));
  if (notReady) return { kind: "blocked", reason: `generate its ${notReady.type} input first (it is ${notReady.status})` };
  return { kind: "run" };
}
