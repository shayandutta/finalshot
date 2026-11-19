import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { budgetHooks, createTransport, LlmClient } from "@frameloop/llm";
import { describe, expect, it } from "vitest";
import { extractFrames } from "../media/frames";
import { JUDGE_FRAMES, judgeShot } from "./judge";

/**
 * Regression (QUICKSTART_MASTERPLAN D6): the v1 judge passed the Paratha shots as green 9/10/9
 * although the outfit changes between shots and shot 2 has an anime face. The v2 judge must
 * never call them green, and must see shot 2 as not a photograph.
 * Real Gemini calls (free tier, 3 vision calls), so it only runs with LIVE_TESTS=1 + GEMINI_API_KEY.
 * Use GEMINI_VISION_MODEL=gemini-3.5-flash: flash-lite passed shots 1 and 3 as green (measured 2026-11-20).
 */
// opt-in only: the normal test run uses fixtures and never spends provider quota
const real = process.env.LIVE_TESTS === "1" && !!process.env.GEMINI_API_KEY;
const dir = resolve(process.cwd(), "../../evals/judge/bad/paratha");

describe.skipIf(!real)("judge v2 on the Paratha run (real Gemini)", () => {
  const client = () => new LlmClient(
    createTransport({ LLM_PROVIDER: "gemini", GEMINI_API_KEY: process.env.GEMINI_API_KEY!, GEMINI_TEXT_MODEL: process.env.GEMINI_TEXT_MODEL, GEMINI_VISION_MODEL: process.env.GEMINI_VISION_MODEL || "gemini-3.5-flash" } as never),
    budgetHooks({ spentUsd: async () => 0, record: async () => undefined }, Infinity),
  );

  it("marks none of the three shots green; shot 2 is not a photograph", async () => {
    const llm = client(); // built inside the test: a skipped suite must not need the key
    const meta = JSON.parse(await readFile(join(dir, "meta.json"), "utf8")) as { characters: string[]; location: string; actions: Record<string, string> };
    const sheet = await readFile(join(dir, "sheet.png"));
    const location = await readFile(join(dir, "location.png"));
    const keyframes = await Promise.all([1, 2, 3].map((n) => readFile(join(dir, `keyframe${n}.png`))));
    const verdicts = [];
    for (const [i, shot] of ["shot1", "shot2", "shot3"].entries()) {
      const frames = await extractFrames(await readFile(join(dir, `${shot}.mp4`)), JUDGE_FRAMES);
      const v = await judgeShot(llm, { frames, sheets: [sheet], location, characters: meta.characters, locationText: meta.location, action: meta.actions[shot]!, otherShots: keyframes.filter((_, j) => j !== i) });
      console.log(`${shot}: ${v.score} · medium ${v.medium} · ${JSON.stringify(v.criteria)} · ${v.reason}`);
      verdicts.push(v);
    }
    expect(verdicts.map((v) => v.score)).not.toContain("green");
    expect(verdicts[1]!.score).toBe("red");
    expect(verdicts[1]!.medium).not.toBe("photograph");
  }, 600_000);

  it("with the planned appearance as source of truth, only the shot that differs from the plan is red", async () => {
    const llm = client();
    const meta = JSON.parse(await readFile(join(dir, "meta.json"), "utf8")) as { location: string; actions: Record<string, string> };
    // the plan says dark shorts: shot 1 matches it, shot 3 (khaki trousers) does not
    const planned = "Leo: Age 30, slim build, gentle face, short messy brown hair. Face: gentle face, wire-rimmed spectacles. Hair: short messy brown hair. Build: slim, about 30. Outfit: plain grey crew-neck t-shirt, dark charcoal knee-length shorts. Footwear: barefoot.";
    const sheet = await readFile(join(dir, "sheet.png"));
    const location = await readFile(join(dir, "location.png"));
    const keyframes = await Promise.all([1, 2, 3].map((n) => readFile(join(dir, `keyframe${n}.png`))));
    const judge = async (i: number) => {
      const shot = `shot${i + 1}`;
      const frames = await extractFrames(await readFile(join(dir, `${shot}.mp4`)), JUDGE_FRAMES);
      const v = await judgeShot(llm, { frames, sheets: [sheet], location, characters: [planned], locationText: meta.location, action: meta.actions[shot]!, otherShots: keyframes.filter((_, j) => j !== i) });
      console.log(`planned ${shot}: ${v.score} · ${JSON.stringify(v.criteria)} · ${v.reason}`);
      return v;
    };
    const [one, three] = [await judge(0), await judge(2)];
    expect(one.criteria.outfit).toBeGreaterThanOrEqual(7);
    expect(one.score).not.toBe("red");
    expect(three.criteria.outfit).toBeLessThanOrEqual(4);
    expect(three.score).toBe("red");
  }, 600_000);
});

