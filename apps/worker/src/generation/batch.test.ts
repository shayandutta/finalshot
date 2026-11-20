import { describe, expect, it } from "vitest";
import { batchReleased, type BatchState } from "./batch";

const prismaWith = (requests: ({ batch?: Partial<BatchState> } | null)[]) =>
  ({ job: { findMany: async () => requests.map((request) => ({ request })) } }) as never;
const job = { id: "j1", projectId: "p", node: { type: "shot_keyframe" } };

describe("batched keyframes on Modal", () => {
  it("waits while another image of the group hasn't generated yet", async () => {
    expect(await batchReleased(prismaWith([null]), job, 1)).toBe(false);
    expect(await batchReleased(prismaWith([{ batch: { phase: "gen" } }]), job, 1)).toBe(false);
  });
  it("first candidates are judged once every other one is waiting or judging", async () => {
    expect(await batchReleased(prismaWith([{ batch: { phase: "wait" } }, { batch: { phase: "judge" } }]), job, 1)).toBe(true);
    expect(await batchReleased(prismaWith([]), job, 1)).toBe(true);
  });
  it("retries wait for the others' judging, so the failures regenerate together", async () => {
    expect(await batchReleased(prismaWith([{ batch: { phase: "judge" } }]), job, 2)).toBe(false);
    expect(await batchReleased(prismaWith([{ batch: { phase: "wait" } }]), job, 2)).toBe(true);
  });
});
