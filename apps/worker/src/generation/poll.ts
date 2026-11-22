import { PermanentError, ProviderStatusSchema, TransientError, type ProviderAdapter, type ProviderStatus } from "@frameloop/providers";
import { CANCELLED_BY_USER } from "@frameloop/shared";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Exponential backoff with jitter: 1s, 2s, 4s ... capped, each randomly
 * shortened by up to half so many jobs do not poll in lockstep.
 */
export function backoffMs(attempt: number, baseMs = 1_000, capMs = 15_000): number {
  const exp = Math.min(capMs, baseMs * 2 ** attempt);
  return exp / 2 + Math.random() * (exp / 2);
}

/** A webhook (when enabled) can wake a waiting poll immediately instead of after its interval. */
const wakers = new Map<string, () => void>();
export function wakePoll(requestId: string): void {
  // fal provider job ids are "<request_id>@<model>"
  for (const [id, wake] of wakers) if (id === requestId || id.startsWith(`${requestId}@`)) wake();
}
function sleepOrWake(id: string, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(done, ms);
    function done() { clearTimeout(t); wakers.delete(id); resolve(); }
    wakers.set(id, done);
  });
}

/**
 * Poll until the provider says succeeded/failed. Gives up after maxMs (default 10 min, SPEC §5.7).
 * Adapters may set their own schedule (fal: 5s -> 10s -> 15s cap); otherwise exponential backoff with jitter.
 */
export async function pollUntilDone(adapter: ProviderAdapter, providerJobId: string, maxMs = 10 * 60_000, opts: { cancelled?: () => Promise<boolean> } = {}): Promise<ProviderStatus> {
  const start = Date.now();
  const schedule = adapter.capabilities.pollMs;
  for (let attempt = 0; ; attempt++) {
    // "Cancel film": stop the provider job (Modal FunctionCall.cancel) and this poll
    if (opts.cancelled && (await opts.cancelled().catch(() => false))) {
      await adapter.cancel?.(providerJobId).catch(() => false);
      throw new PermanentError(CANCELLED_BY_USER);
    }
    const status = ProviderStatusSchema.parse(await adapter.getStatus(providerJobId));
    if (status.state === "succeeded" || status.state === "failed") return status;
    if (Date.now() - start > maxMs) throw new TransientError(`provider job ${providerJobId} still ${status.state} after ${maxMs / 60_000} min`);
    const wait = schedule ? schedule[Math.min(attempt, schedule.length - 1)]! * (0.95 + Math.random() * 0.1) : backoffMs(attempt);
    await sleepOrWake(providerJobId, wait);
  }
}

/** Download a provider output right away (provider URLs expire). */
export async function fetchOutput(url: string): Promise<Buffer> {
  if (url.startsWith("file://")) return readFile(fileURLToPath(url));
  const res = await fetch(url);
  if (res.status >= 500) throw new TransientError(`download failed: HTTP ${res.status}`);
  if (!res.ok) throw new PermanentError(`download failed: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
