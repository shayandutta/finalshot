"use client";
import { usd, type CostPreview } from "@frameloop/shared";
import { useEffect, useState } from "react";
import { api } from "./api";
import type { ApiNode } from "./types";

/** One request per (project, graph state), shared by every card that asks (the storyboard and the movie card). */
const inflight = new Map<string, Promise<CostPreview>>();

/**
 * Price before spend: GET /projects/:id/cost-preview, fetched again whenever a node's status, approval or seed changes
 * (debounced). `loading` while the prices are not for the current graph; `failed` when the API could not price.
 */
export function useCostPreview(projectId: string, nodes: ApiNode[] | undefined) {
  const [state, setState] = useState<{ preview: CostPreview | null; for: string | null; failed: boolean }>({ preview: null, for: null, failed: false });
  const signature = (nodes ?? []).map((n) => `${n.id}:${n.status}:${n.approved ?? ""}:${n.seed}`).join("|");
  useEffect(() => {
    if (!nodes) return;
    let live = true;
    const t = setTimeout(() => {
      const key = `${projectId}#${signature}`;
      let p = inflight.get(key);
      if (!p) {
        p = api.costPreview(projectId);
        inflight.set(key, p);
        void p.catch(() => undefined).finally(() => setTimeout(() => inflight.delete(key), 2_000));
      }
      p.then((v) => { if (live) setState({ preview: v, for: signature, failed: false }); }).catch(() => { if (live) setState((s) => ({ ...s, for: signature, failed: true })); });
    }, 400);
    return () => { live = false; clearTimeout(t); };
  }, [projectId, signature]); // eslint-disable-line react-hooks/exhaustive-deps
  // loading = the shown prices are not for the graph as it is now (a button waits for its fresh price)
  return { preview: state.preview, loading: state.for !== signature, failed: state.for === signature && state.failed };
}

/** One unit everywhere: "~$1.23" ($0 shows as "~$0.00"). */
export const price = (n: number) => `~${usd(n)}`;
