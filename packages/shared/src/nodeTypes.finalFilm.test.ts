import { describe, expect, it } from "vitest";
import { parseParams } from "./nodeTypes";

describe("final_film params", () => {
  it("keeps the per-film switches the assembly worker reads (audio, finish, editorPass, onlyOrdered)", () => {
    const p = parseParams("final_film", { shotOrder: ["a", "b"], audio: false, finish: true, editorPass: true, onlyOrdered: true });
    expect(p).toEqual({ shotOrder: ["a", "b"], audio: false, finish: true, editorPass: true, onlyOrdered: true });
  });
  it("leaves them out when not given", () => {
    expect(parseParams("final_film", {})).toEqual({ shotOrder: [] });
  });
});
