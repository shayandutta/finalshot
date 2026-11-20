import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ledger } from "./checks";
import { GOLDEN_DIR, type RunRecord } from "./types";

/**
 * Mountain Wanderer (2026-11-20) is the regression fixture (ROADMAP §4 A2 item 7): its real
 * keyframes, clips and film must fail on the four bugs we found. Indoor/outdoor answers are the
 * cached Gemini verdicts in run.json, so this test makes no calls.
 */
const dir = join(GOLDEN_DIR, "fixtures", "mountain-wanderer");

describe("golden ledger on the Mountain Wanderer fixture", () => {
  it("fails duplicates, indoor location, 480p assembly and the dropped camera move", async () => {
    const run = JSON.parse(await readFile(join(dir, "run.json"), "utf8")) as RunRecord;
    const { entries, metrics } = await ledger(run, dir, { settingOf: async () => { throw new Error("verdicts must come from the cache"); } });
    const ok = (id: string) => entries.find((e) => e.id === id)?.ok;

    expect(ok("distinct.keyframes")).toBe(false);
    expect(metrics.duplicateKeyframes).toBe(3);
    expect(ok("setting")).toBe(false);
    expect(ok("resolution.film")).toBe(false);
    expect(ok("camera.helical")).toBe(false);
    // and the rest of what went wrong that day
    expect(ok("live.mainSubject")).toBe(false);
    expect(ok("native.length")).toBe(true); // 4 + 3 + 3 s was wrong under the old 5 s rule; A2.5 allows 3-5 s shots
    expect(ok("reference.asImage")).toBe(false);
    expect(ok("aspect.film")).toBe(false);
  });
});
