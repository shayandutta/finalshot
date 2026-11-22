import { describe, expect, it } from "vitest";
import type { ProviderAdapter } from "@frameloop/providers";
import { pollUntilDone } from "./poll";

/** Part D "Cancel film": a poll stops at its next check and cancels the provider job (Modal FunctionCall). */
describe("pollUntilDone cancel", () => {
  const adapter = (cancelled: string[]) => ({
    id: "fake", capabilities: { kind: "video", imageRefs: 1, pollMs: [1] },
    estimateCost: () => 0, submit: async () => ({ providerJobId: "fc-1" }),
    getStatus: async () => ({ state: "running" as const }),
    cancel: async (id: string) => { cancelled.push(id); return true; },
  }) as unknown as ProviderAdapter;

  it("throws 'cancelled by user' and cancels the call once the job is closed", async () => {
    const seen: string[] = [];
    let polls = 0;
    await expect(pollUntilDone(adapter(seen), "fc-1", 60_000, { cancelled: async () => ++polls > 2 })).rejects.toThrow("cancelled by user");
    expect(seen).toEqual(["fc-1"]);
  });

  it("without a cancel check it polls as before (gives up at maxMs)", async () => {
    await expect(pollUntilDone(adapter([]), "fc-1", 5)).rejects.toThrow(/still running/);
  });
});
