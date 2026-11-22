/**
 * A resource outage (Shayan, 2026-11-22): every model the step could use is overloaded, out of quota or capped.
 * The UI shows one plain line for it; the raw provider error stays in the server log only. While retries are
 * still running the step just stays active (no error text).
 */
export const OUTAGE_NOTE = "Stopped: resource outage";
export const OUTAGE_TEXT = "Planning stopped because of a resource outage (the AI models are busy or out of quota right now). Your idea is saved: send it again in a few minutes.";

export function isResourceOutage(err: unknown): boolean {
  const e = err as { name?: string; status?: number; message?: string };
  if (["QuotaExceededError", "ModelExhaustedError", "BudgetExceededError"].includes(e?.name ?? "")) return true;
  if (e?.status === 503 || e?.status === 429) return true;
  return /RESOURCE_EXHAUSTED|"status"\s*:\s*"UNAVAILABLE"|high demand|overloaded|quota|cap reached|budget reached|out until|Gemini is unavailable/i.test(String(e?.message ?? ""));
}
