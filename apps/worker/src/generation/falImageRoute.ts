import { appendFalSpend, FAL_IMAGE_JOB_PREFIX, FalImageAdapter, type FalBudget } from "@frameloop/providers";
import { FAL_IMAGE_NODE_TYPES, falImageConfig, falKeyframeVideoRoute } from "@frameloop/shared";
import { ledgerPath } from "@frameloop/llm";

/**
 * Cheap setup (2026-11-29, docs/CHEAP_SETUP_1129.md): with FAL_KEY set (not mock, FAL_KEYFRAMES != 0) the worker keeps
 * a fal image adapter (FAL_IMAGE_MODEL, default Seedream 5 Lite) next to its other engines. Unset = undefined: stills
 * stay on today's engine (Gemini / klein), never silently on another paid model.
 */
export function falImageAdapterFromEnv(env: Record<string, string | undefined>, budget: FalBudget, ledger: () => string = ledgerPath): FalImageAdapter | undefined {
  const cfg = falImageConfig(env);
  if (!cfg.on) return undefined;
  return new FalImageAdapter(cfg.model, { key: env.FAL_KEY! }, budget, (s) => appendFalSpend(ledger(), { item: s.item, costUsd: s.costUsd, source: s.source }));
}

/**
 * Which image engine makes this node: fal when the adapter is on, the node is a portrait / plate / keyframe (never the
 * user's own photo), and the FILM's clips are on fal H3 or the mix. A job that already submitted elsewhere stays there
 * (its provider job id says where). Takes precedence over the Gemini route (KEYFRAME_ENGINE=gemini). Pure.
 */
export function falImageRoute(job: { node: { type: string; modelId: string }; providerJobId?: string | null }, filmVideoModelId: string | null | undefined, on: boolean): boolean {
  if (!on || !FAL_IMAGE_NODE_TYPES.has(job.node.type) || job.node.modelId === "upload:reference") return false;
  if (!falKeyframeVideoRoute(filmVideoModelId)) return false;
  return !job.providerJobId || job.providerJobId.startsWith(FAL_IMAGE_JOB_PREFIX);
}
