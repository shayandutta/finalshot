import { describe, expect, it } from "vitest";
import { batchReleased, type BatchState } from "./batch";

const prismaWith = (requests: ({ batch?: Partial<BatchState> } | null)[], seen?: { where?: unknown }) =>
  ({ job: { findMany: async (args: { where: unknown }) => { if (seen) seen.where = args.where; return requests.map((request) => ({ request })); } } }) as never;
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
  it("refs blocked on an unfinished parent (side sheet waiting on the front sheet) don't hold the batch", async () => {
    const seen: { where?: any } = {};
    const ref = { id: "front", projectId: "p", node: { type: "character_sheet" } };
    expect(await batchReleased(prismaWith([], seen), ref, 1)).toBe(true);
    expect(seen.where.node.type.in).toEqual(["character_sheet", "location_ref"]);
    // any unfinished parent excludes the job (not only a shot_video parent)
    expect(seen.where.node.inEdges).toEqual({ none: { from: { status: { not: "succeeded" } } } });
  });
});
