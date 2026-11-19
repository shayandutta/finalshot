import { createHash } from "node:crypto";
import { parentsOf, topoOrder, type DagEdge } from "./dag";
import { stableJson } from "./stableJson";

/**
 * Content hash of a node (SPEC §5.3). Node-only (uses node:crypto), so it is
 * exported from "@frameloop/shared/hash", not the browser-safe main entry.
 */

export interface HashInput {
  type: string;
  params: unknown;
  provider: string;
  modelId: string;
  seed: number;
  parentHashes: string[];
}

export function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/** sha256 of the node's recipe. Parent hashes are sorted, so edge order never matters. */
export function nodeHash(input: HashInput): string {
  return sha256(
    stableJson({
      type: input.type,
      params: input.params,
      provider: input.provider,
      modelId: input.modelId,
      seed: input.seed,
      parentHashes: [...input.parentHashes].sort(),
    }),
  );
}

export type HashableNode = Omit<HashInput, "parentHashes"> & { id: string };

/**
 * The hash every node *should* have right now, computed parents-first.
 * A change anywhere upstream flows down through parentHashes.
 */
export function currentHashes(nodes: readonly HashableNode[], edges: readonly DagEdge[]): Map<string, string> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const parents = parentsOf(edges);
  const hashes = new Map<string, string>();

  for (const id of topoOrder([...byId.keys()], edges)) {
    const node = byId.get(id)!;
    const parentHashes = (parents.get(id) ?? []).map((p) => hashes.get(p)!);
    hashes.set(id, nodeHash({ ...node, parentHashes }));
  }
  return hashes;
}

/** An output is valid only if it was produced from the current recipe. */
export function isOutputValid(outputHash: string | null | undefined, current: string): boolean {
  return outputHash != null && outputHash === current;
}
