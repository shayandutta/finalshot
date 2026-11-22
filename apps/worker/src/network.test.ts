import { NetworkDownError, NETWORK_PAUSE_MAX_MS, TransientError } from "@frameloop/providers";
import { describe, expect, it } from "vitest";
import { pauseForNetwork } from "./network";

function fakes(data: { jobId: string; netPausedSince?: number }) {
  const calls: { delayedTo?: number; data?: unknown; error?: string; published?: string } = {};
  const bull = { data, updateData: async (d: unknown) => { calls.data = d; }, moveToDelayed: async (t: number) => { calls.delayedTo = t; } };
  const deps = {
    prisma: { job: { update: async ({ data: d }: { data: { error: string } }) => { calls.error = d.error; return { id: "j1", projectId: "p1", nodeId: "n1" }; } } },
    redis: { publish: async (_c: string, m: string) => { calls.published = m; return 1; } },
    logger: { warn: () => undefined },
  };
  return { bull, deps, calls };
}

describe("a job pauses while our network is down (Shayan 2026-11-22)", () => {
  it("network down -> delayed 60 s, an attempt is not used, the UI says it resumes by itself", async () => {
    const f = fakes({ jobId: "j1" });
    const paused = await pauseForNetwork(f.deps as never, f.bull as never, new NetworkDownError("Modal request failed: fetch failed (ENOTFOUND)", "ENOTFOUND"), "t", 1_000);
    expect(paused).toBe(true);
    expect(f.calls.delayedTo).toBe(61_000);
    expect(f.calls.data).toEqual({ jobId: "j1", netPausedSince: 1_000 });
    expect(f.calls.error).toMatch(/network down \(ENOTFOUND\), paused/);
  });
  it("other transient errors are not network pauses", async () => {
    const f = fakes({ jobId: "j1" });
    expect(await pauseForNetwork(f.deps as never, f.bull as never, new TransientError("Modal 503"), "t", 1_000)).toBe(false);
  });
  it("after 2 h of pausing it gives up (ordinary failure path)", async () => {
    const f = fakes({ jobId: "j1", netPausedSince: 0 });
    expect(await pauseForNetwork(f.deps as never, f.bull as never, new NetworkDownError("x", "ENOTFOUND"), "t", NETWORK_PAUSE_MAX_MS)).toBe(false);
  });
});
