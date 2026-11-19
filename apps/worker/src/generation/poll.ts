import { PermanentError, ProviderStatusSchema, TransientError, type ProviderAdapter, type ProviderStatus } from "@frameloop/providers";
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

/** Poll until the provider says succeeded/failed. Gives up after maxMs (default 10 min, SPEC §5.7). */
export async function pollUntilDone(adapter: ProviderAdapter, providerJobId: string, maxMs = 10 * 60_000): Promise<ProviderStatus> {
  const start = Date.now();
  for (let attempt = 0; ; attempt++) {
    const status = ProviderStatusSchema.parse(await adapter.getStatus(providerJobId));
    if (status.state === "succeeded" || status.state === "failed") return status;
    if (Date.now() - start > maxMs) throw new TransientError(`provider job ${providerJobId} still ${status.state} after ${maxMs / 60_000} min`);
    await sleep(backoffMs(attempt));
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
