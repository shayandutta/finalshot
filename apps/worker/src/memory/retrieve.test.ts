import { describe, expect, it, vi } from "vitest";
import { memoryFor, memoryPromptsOn } from "./retrieve";

const look = { size: "close", lensMm: 85, angle: "eye_level", move: "static", time: "morning", interior: false, place: "Lake", light: "soft daylight", mood: null, intensity: null, people: 1, style: null };
const row = (jobId: string, projectId: string, label: string, extra: Record<string, unknown> = {}) => ({ jobId, nodeId: jobId, projectId, userId: "u1", kind: "keyframe", label, strength: "strong", why: "", look, complaint: null, spec: {}, embedding: [1, 0], ...extra });

function fakeDeps(rows: unknown[], rules: unknown[] = [], ratings: unknown[] = []) {
  return {
    prisma: {
      project: { findUnique: vi.fn(async () => ({ userId: "u1" })) },
      craftRule: { findMany: vi.fn(async () => rules) },
      shotMemory: { findMany: vi.fn(async () => rows) },
      shotRating: { findMany: vi.fn(async () => ratings) },
    },
    logger: { warn: vi.fn() },
  } as never;
}
const node = { id: "n1", projectId: "p0", params: { spec: { size: "close", lensMm: 85, actionStart: "she sips" } } } as never;
const embed = vi.fn(async (a: { contents: string[] }) => ({ embeddings: a.contents.map(() => ({ values: [1, 0] })) }));

describe("memoryFor (M2/M3 live)", () => {
  it("off unless MEMORY_PROMPTS=1", () => {
    expect(memoryPromptsOn({})).toBe(false);
    expect(memoryPromptsOn({ MEMORY_PROMPTS: "1" })).toBe(true);
  });
  it("craft from similar good shots + the approver's rejection note + approved rules", async () => {
    const deps = fakeDeps(
      [row("g", "p1", "good"), row("b", "p2", "bad")],
      [{ kind: "keyframe", useCase: null, text: "faces fully detailed", status: "approved" }],
      [{ jobId: "b", rating: 2, note: "looks like ai face", by: "approver" }],
    );
    const lines = await memoryFor(deps, node, { embed, ledger: "/dev/null" });
    expect(lines?.join("\n")).toContain("85mm, soft daylight");
    expect(lines?.join("\n")).toContain("approver rejected: looks like ai face");
    expect(lines?.at(-1)).toBe("House rules from the approver: faces fully detailed");
  });
  it("empty memory: no embedding call (no cost), no lines", async () => {
    embed.mockClear();
    expect(await memoryFor(fakeDeps([]), node, { embed, ledger: "/dev/null" })).toBeUndefined();
    expect(embed).not.toHaveBeenCalled();
  });
  it("a failure never blocks the shot", async () => {
    const deps = fakeDeps([row("g", "p1", "good")]);
    const bad = vi.fn(async () => { throw new Error("quota"); });
    expect(await memoryFor(deps, node, { embed: bad as never, ledger: "/dev/null" })).toBeUndefined();
  });
});
