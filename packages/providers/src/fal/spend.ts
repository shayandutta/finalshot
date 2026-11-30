import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { ProviderQuotaError } from "../types";

/**
 * fal (Seedance) is paid from the owner's prepaid fal balance. Every clip goes in the spend ledger as one "fal" line, and a
 * hard cap (FAL_MAX_USD) pauses new fal jobs before they are sent: they wait like a quota wait and never move to
 * another paid model.
 */
export interface FalBudget {
  capUsd: number;
  spentUsd: () => number;
}

/** The fal cap is reached (or this clip would pass it): the job waits until the owner raises FAL_MAX_USD. */
export class FalPausedError extends ProviderQuotaError {
  readonly retryAfterMs = 30 * 60_000;
  constructor(detail: string) {
    super(`fal paused (spend cap reached): ${detail}. Tell the owner; jobs wait until he raises FAL_MAX_USD.`);
    this.name = "FalPausedError";
  }
}

/** Total fal $ so far: the sum of the ledger's "fal" lines (all days: the cap covers the whole prepaid balance). */
export function falSpentUsd(file: string): number {
  if (!existsSync(file)) return 0;
  let total = 0;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as { app?: string; jobUsd?: number | null };
      if (e.app === "fal" && typeof e.jobUsd === "number") total += e.jobUsd;
    } catch { /* a torn line is skipped */ }
  }
  return Math.round(total * 1e6) / 1e6;
}

/** One ledger line per finished fal clip (CLAUDE.md spend ledger). `item` names the model, length and job. */
export function appendFalSpend(file: string, s: { item: string; costUsd: number; source?: string }): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify({
    time: new Date().toISOString(), app: "fal", item: s.item, guardUsd: null, jobUsd: Math.round(s.costUsd * 1e6) / 1e6,
    source: s.source ?? "real clip size x seconds x SEEDANCE_PER_KTOK (packages/shared/src/pricing.ts; fal llms.txt, read 2026-11-26)",
  }) + "\n");
}

/** Throws FalPausedError when this clip's estimate would take the total past the cap. */
export function checkFalBudget(budget: FalBudget | undefined, estimateUsd: number): void {
  if (!budget) return;
  const spent = budget.spentUsd();
  if (spent + estimateUsd > budget.capUsd) {
    throw new FalPausedError(`$${spent.toFixed(2)} spent + ~$${estimateUsd.toFixed(2)} for this clip > cap $${budget.capUsd.toFixed(2)}`);
  }
}
