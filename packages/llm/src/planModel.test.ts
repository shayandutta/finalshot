import { describe, expect, it } from "vitest";
import { PlanModelTransport } from "./factory";
import { QuotaExceededError, type LlmRequest } from "./types";
import { VertexPausedError } from "./vertexSpend";

const req = (planMode?: "idea" | "script"): LlmRequest => ({ purpose: "shotlist", system: "", prompt: "p", attempt: 0, ...(planMode ? { planMode } : {}) });
function fake(outModels: string[], err: () => Error = () => new QuotaExceededError("out")) {
  const calls: string[] = [];
  return { calls, t: { name: "g", complete: async (r: LlmRequest) => { calls.push(r.model!); if (outModels.includes(r.model!)) throw err(); return { text: "{}", inputTokens: 0, outputTokens: 0, model: r.model! }; } } };
}

describe("Part E: plans are made on flash; flash-lite only for a Script-mode plan when flash is out", () => {
  it("every plan goes to flash first", async () => {
    const f = fake([]);
    await new PlanModelTransport(f.t, "flash", "lite").complete(req("idea"));
    expect(f.calls).toEqual(["flash"]);
  });
  it("flash out: a Script-mode plan falls back to lite", async () => {
    const f = fake(["flash"]);
    expect((await new PlanModelTransport(f.t, "flash", "lite").complete(req("script"))).model).toBe("lite");
  });
  it("flash out: an Idea-mode plan (or one with no mode) never uses lite, it waits", async () => {
    for (const m of ["idea", undefined] as const) {
      const f = fake(["flash"]);
      await expect(new PlanModelTransport(f.t, "flash", "lite").complete(req(m))).rejects.toBeInstanceOf(QuotaExceededError);
      expect(f.calls).toEqual(["flash"]);
    }
  });
  it("Vertex paused: no fallback at all", async () => {
    const f = fake(["flash"], () => new VertexPausedError("cap", "x"));
    await expect(new PlanModelTransport(f.t, "flash", "lite").complete(req("script"))).rejects.toBeInstanceOf(VertexPausedError);
    expect(f.calls).toEqual(["flash"]);
  });
});
