import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkPlaceFit } from "./shotList";

const lantern = JSON.parse(readFileSync(join(__dirname, "../../../evals/judge/regressions/lantern/plan.json"), "utf8"));

describe("one location per place (Lantern Keeper 2026-11-22, Part A1/C)", () => {
  it("the Lantern plan is sent back: the merged wilderness location, shots in places their location lacks, sh5 without a location", () => {
    const errs = checkPlaceFit(lantern);
    expect(errs.some((e) => /location l1 "Wilderness Landscapes" describes several places/.test(e))).toBe(true);
    expect(errs.some((e) => /shot sh5 has no location/.test(e))).toBe(true);
    expect(errs.some((e) => /shot sh7 is set at a house but its location l1/.test(e))).toBe(true);
  });
  it("one place per location with every shot in a place its location describes passes", () => {
    const ok = {
      locations: [{ id: "l1", name: "Sea Cliff", description: "A high sea cliff above grey water." }, { id: "l2", name: "Stone House", description: "A small stone house on open moorland." }],
      shots: [
        { id: "s1", locationId: "l1", characterIds: ["c1"], subjectIds: [], firstFrame: "Medium shot. She stands at the edge of the sea cliff." },
        { id: "s2", locationId: "l2", characterIds: ["c1"], subjectIds: [], firstFrame: "Wide shot. She stands before the stone house." },
      ],
    };
    expect(checkPlaceFit(ok as never)).toEqual([]);
  });
});
