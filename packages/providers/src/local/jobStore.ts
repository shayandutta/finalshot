import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderStatus } from "../types";

/**
 * Local provider job state (mock and Cloudflare adapters), kept as small JSON files in the OS temp dir,
 * so getStatus still works after the worker restarts.
 */
const DIR = join(tmpdir(), "frameloop-mock");
mkdirSync(DIR, { recursive: true });

/** A mock job that has been "running" this long was lost (its process died). */
const LOST_AFTER_MS = 2 * 60_000;

interface MockState extends ProviderStatus {
  startedAt: number;
}

export const mockPath = (name: string) => join(DIR, name);

export async function createMockJob(prefix = "mock"): Promise<string> {
  const id = `${prefix}-${randomUUID()}`;
  await writeState(id, { state: "running", startedAt: Date.now() });
  return id;
}

/** Atomic: write a temp file, then rename over the state file (a reader never sees half a file). */
export async function writeState(id: string, state: MockState): Promise<void> {
  const tmp = mockPath(`${id}.${randomUUID().slice(0, 8)}.tmp`);
  await writeFile(tmp, JSON.stringify(state));
  await rename(tmp, mockPath(`${id}.json`));
}

export async function readState(id: string): Promise<ProviderStatus> {
  let state: MockState;
  try {
    state = JSON.parse(await readFile(mockPath(`${id}.json`), "utf8")) as MockState;
  } catch {
    return { state: "failed", error: `unknown mock job ${id}` };
  }
  if (state.state === "running" && Date.now() - state.startedAt > LOST_AFTER_MS) {
    return { state: "failed", error: "mock job lost (worker restarted mid-run)" };
  }
  return { state: state.state, outputUrl: state.outputUrl, error: state.error, costUsd: state.costUsd };
}

/**
 * Run the fake generation in the background, the way a real provider would:
 * submit returns at once, getStatus reports progress. ~3s delay (SPEC §5.5).
 * A prompt containing "[fail]" fails on purpose, to test credit release.
 */
export function runInBackground(id: string, prompt: string, render: () => Promise<string>, delayMs = 3000): void {
  const startedAt = Date.now();
  setTimeout(async () => {
    try {
      if (prompt.includes("[fail]")) throw new Error("forced failure ([fail] in prompt)");
      const file = await render();
      await writeState(id, { state: "succeeded", outputUrl: `file://${file}`, startedAt });
    } catch (err) {
      await writeState(id, { state: "failed", error: (err as Error).message, startedAt });
    }
  }, delayMs);
}
