import { spawn } from "node:child_process";
import { writeFile, rename } from "node:fs/promises";
import { join } from "node:path";

/**
 * Outage-proofing for long runs (2026-11-21: the Mac slept and DNS dropped mid-run, so the
 * auto-resume ran offline and every step failed with "fetch failed" or a clock-skew 403).
 */

/** A network blip worth retrying: no response at all, a 5xx, or a storage 403 because the clock was off. */
export function isTransient(err: unknown, status?: number, body = ""): boolean {
  const msg = `${(err as Error | undefined)?.message ?? ""} ${(err as { cause?: { code?: string; message?: string } } | undefined)?.cause?.code ?? ""} ${body}`;
  if (status !== undefined && status >= 500) return true;
  if (status === 403 && /RequestTimeTooSkewed|time.{0,20}skew|request time|clock/i.test(body)) return true;
  return /fetch failed|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|UND_ERR_|socket hang up|network/i.test(msg);
}

/** Thrown for an HTTP answer, so the retry can look at the status and body. */
export class HttpError extends Error {
  constructor(message: string, readonly status: number, readonly body: string) { super(message); }
}

export const RETRY_DELAYS_MS = [5_000, 20_000, 60_000];

/** Up to 3 tries with backoff on transient failures; anything else (or the last try) throws as is. */
export async function withRetry<T>(label: string, fn: () => Promise<T>, opts: { tries?: number; delays?: number[]; log?: (s: string) => void; sleep?: (ms: number) => Promise<void> } = {}): Promise<T> {
  const tries = opts.tries ?? 3;
  const delays = opts.delays ?? RETRY_DELAYS_MS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const e = err as HttpError;
      if (attempt >= tries || !isTransient(err, e.status, e.body)) throw err;
      const wait = delays[Math.min(attempt - 1, delays.length - 1)]!;
      (opts.log ?? console.log)(`  ${label}: ${String(e.message).slice(0, 120)} — retry ${attempt + 1}/${tries} in ${Math.round(wait / 1000)}s`);
      await sleep(wait);
    }
  }
}

/** macOS: keep the Mac awake (display, idle, disk, system, user activity) while this process lives. */
export function keepAwake(): void {
  if (process.platform !== "darwin" || process.env.FRAMELOOP_NO_CAFFEINATE) return;
  try {
    const c = spawn("caffeinate", ["-dimsu", "-w", String(process.pid)], { detached: true, stdio: "ignore" });
    c.on("error", () => undefined);
    c.unref();
  } catch { /* not fatal */ }
}

export type RunStatus = {
  run: string; mode: string; pid: number; startedAt: string; updatedAt: string;
  step: string; idea: string | null; done: number; total: number;
  modalSpentUsd: number | null; modalCapUsd: number | null; stopped: string | null; finished: boolean;
};

/** Live out/golden/<run>/status.json: what's running now, how far, Modal spend so far. Written atomically. */
export function statusWriter(runDir: string, init: Pick<RunStatus, "mode" | "total" | "modalCapUsd">) {
  const s: RunStatus = { run: runDir.split("/").pop()!, mode: init.mode, pid: process.pid, startedAt: new Date().toISOString(), updatedAt: "", step: "starting", idea: null, done: 0, total: init.total, modalSpentUsd: null, modalCapUsd: init.modalCapUsd, stopped: null, finished: false };
  let chain = Promise.resolve();
  const update = (patch: Partial<RunStatus>) => {
    Object.assign(s, patch, { updatedAt: new Date().toISOString() });
    const body = JSON.stringify(s, null, 2) + "\n";
    chain = chain.then(async () => {
      const tmp = join(runDir, "status.json.tmp");
      await writeFile(tmp, body);
      await rename(tmp, join(runDir, "status.json"));
    }).catch(() => undefined);
    return chain;
  };
  return { update, get: () => ({ ...s }) };
}
