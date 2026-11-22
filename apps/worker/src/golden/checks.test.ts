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

  it("editor pass §8: cached cut verdicts add 'cuts continuous: k/n' as a film line, never a lock", async () => {
    const run = JSON.parse(await readFile(join(dir, "run.json"), "utf8")) as RunRecord;
    run.cutVerdicts = [
      { from: "s1", to: "s2", continuous: true, problems: [], reason: "flows" },
      { from: "s2", to: "s3", continuous: false, problems: ["light: sun jumps up"], reason: "light jumps" },
    ];
    const before = (await ledger({ ...run, cutVerdicts: undefined }, dir, { settingOf: async () => "outdoor" })).metrics.locksTotal;
    const { entries, metrics } = await ledger(run, dir, { settingOf: async () => "outdoor" });
    const cut = entries.find((e) => e.id === "film.cuts")!;
    expect(cut.ok).toBe(false);
    expect(cut.detail).toBe("cuts continuous: 1/2 · s2->s3 light: sun jumps up");
    expect(metrics.locksTotal).toBe(before);
  });
});

describe("judge mix in the run report (quota chain)", async () => {
  const { judgeMix } = await import("./report");
  it("counts the final verdict model of every gated image, sonnet as its own bucket", () => {
    const job = (...models: string[]) => ({ request: { gate: models.map((model) => ({ model })) } });
    const results = [{ run: { jobs: [job("gemini-3.5-flash"), job("gemini-3.5-flash", "gemini-3.5-flash-lite"), job("claude-sonnet-5-5"), job("gemini-3.5-flash"), { request: {} }] } }] as never;
    expect(judgeMix(results)).toBe("judged: flash 2, flash-lite 1, sonnet 1");
  });
});
