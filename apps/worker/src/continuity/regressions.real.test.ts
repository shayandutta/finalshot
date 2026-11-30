import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { budgetHooks, createTransport, LlmClient } from "@frameloop/llm";
import { animalGateProblems, bodyCountFields, keyframeGateProblems, type ShotVerdict } from "@frameloop/shared";
import { describe, expect, it } from "vitest";
import { isSoftProblem, keyframeJudgeInput, referenceGateProblems, referenceJudgeInput, withBodyCount, type ReferenceJudgeContext } from "../generation/keyframeGate";
import { countBodies, judgeShot, judgeWithRetry, withGazeVote } from "./judge";

/**
 * LIVE judge regressions (Phase 3 review, 2026-11-22): real keyframes the judge passed although they
 * stare into the lens, show two red doors, stand on an ice slab under a "rocky ridge", or change the light
 * between two shots of one place. Each case is asked EXACTLY what the keyframe gate asks
 * (keyframeJudgeInput), with the plan's firstFrame / action / people / gaze, refs and previous shot.
 * evals/judge/regressions/meta.json says what each must fail and why.
 *
 * Opt-in only (free Gemini quota): LIVE_TESTS=1 + GEMINI_API_KEY. Never Claude: the transport is Gemini only
 * and every call pins its model. 7 cases x 2 models = 14 judge calls per run (more only on repairs / 503s).
 *   REGRESSION_MODELS=gemini-3.5-flash   REGRESSION_CASES=ridge-dawn/s1,paratha/sh3   (narrow a re-run)
 * A call that is still 503 after the transport's retries and one more 30 s retry is "unavailable":
 * printed, written to the results file, never counted as a pass or a fail (re-run it later).
 * Asserted: gaze on BOTH models; object count, ground (onePlace) and sameLight on gemini-3.5-flash (the
 * product judge); flash-lite's answers on those are recorded only. "disputed" cases are recorded only.
 * Desert Sunset (the owner's review items 1-3, 2026-11-22): REFERENCE cases ("reference": the sheet's node type and
 * params) are asked exactly what the reference gate asks (referenceJudgeInput) and expect the whole gate to
 * fail or pass; keyframe cases with "animalHard" expect a HARD gate problem about an animal, from the separate
 * no-plan body count (countBodies, 1 call; a case expecting only that skips the big judge). Both asserted on
 * every model (the product falls back to flash-lite when flash is out of quota).
 */
const real = process.env.LIVE_TESTS === "1" && !!process.env.GEMINI_API_KEY;
const dir = resolve(process.cwd(), "../../evals/judge/regressions");
const PRODUCT_JUDGE = "gemini-3.5-flash";

type Expect = { gaze?: "no" | "yes"; sameLight?: "no"; onePlace?: "no"; objectCount?: Record<string, number>; gate?: "fail" | "pass"; animalHard?: true };
interface Case {
  id: string; image: string; previous?: string; expect: Expect; why: string; disputed?: boolean;
  params?: { action?: string; firstFrame?: string; people?: number; accessories?: string[]; emotion?: string; framingText?: string; camera?: string };
  sheets?: { file: string; description: string; kind?: string }[];
  location?: { file?: string; description: string; interior?: boolean; crowd?: boolean };
  /** a reference image (character sheet / place plate) instead of a keyframe */
  reference?: { type: ReferenceJudgeContext["type"]; params: ReferenceJudgeContext["params"] };
}

/**
 * What a verdict must show for one expectation; returns the miss, or undefined when it holds.
 * gateProblems: the product gate's problems for this verdict (reference or keyframe gate).
 */
export function missOf(v: ShotVerdict, check: keyof Expect, want: Expect[keyof Expect], plannedPeople: number, gateProblems: string[] = []): string | undefined {
  const answer = (c: string) => (v.checks as Record<string, { answer: string; reason: string } | undefined> | undefined)?.[c];
  if (check === "gate") {
    const failed = gateProblems.length > 0;
    return (want === "fail") === failed ? undefined : `gate ${failed ? "FAILED" : "PASSED"}, expected ${String(want)} (${failed ? gateProblems.join("; ") : v.reason})`;
  }
  if (check === "animalHard") {
    const hard = gateProblems.filter((p) => !isSoftProblem(p));
    return hard.some((p) => /^animal/i.test(p)) ? undefined : `no hard animal problem (gate: ${gateProblems.length ? gateProblems.join("; ") : "passed"})`;
  }
  if (check === "objectCount") {
    const objects = (v as { objects?: { item: string; count: number }[] }).objects ?? [];
    const hard = keyframeGateProblems(v, plannedPeople).filter((p) => !isSoftProblem(p));
    for (const [item, count] of Object.entries(want as Record<string, number>)) {
      const seen = objects.find((o) => o.item.toLowerCase().includes(item.toLowerCase()));
      if (!seen || seen.count < count) return `${item}: counted ${seen ? seen.count : "nothing (not asked)"}, ${count} in the image`;
      if (!hard.some((p) => p.includes(item))) return `${item}: counted ${seen.count} but the gate has no hard problem`;
    }
    return undefined;
  }
  const a = answer(check);
  return a?.answer === want ? undefined : `${check}: ${a ? `"${a.answer}" (${a.reason})` : "not asked"}, expected "${want}"`;
}

describe.skipIf(!real)("judge regressions, Phase 3 review (real Gemini, free tier)", () => {
  it("fails every planted problem: gaze, two doors, the ice slab, the light jumps", async () => {
    let calls = 0;
    const llm = new LlmClient(
      createTransport({ LLM_PROVIDER: "gemini", GEMINI_API_KEY: process.env.GEMINI_API_KEY!, GEMINI_TEXT_MODEL: "gemini-3.5-flash-lite", GEMINI_VISION_MODEL: PRODUCT_JUDGE } as never),
      budgetHooks({ spentUsd: async () => 0, record: async () => void calls++ }, Infinity),
    );
    const meta = JSON.parse(await readFile(join(dir, "meta.json"), "utf8")) as { models: string[]; cases: Case[] };
    const models = process.env.REGRESSION_MODELS?.split(",") ?? meta.models;
    const only = process.env.REGRESSION_CASES?.split(",");
    const img = (f: string) => readFile(join(dir, f));
    const rows: { case: string; model: string; check: string; ok?: boolean; asserted: boolean; miss?: string; unavailable?: string; answers?: unknown }[] = [];
    for (const model of models) for (const c of meta.cases.filter((x) => !only || only.includes(x.id))) {
      // a reference is asked what the reference gate asks; a keyframe what the keyframe gate asks
      const ref = c.reference ? referenceJudgeInput({ type: c.reference.type, params: c.reference.params, image: await img(c.image), model }) : undefined;
      const kf = ref ? undefined : keyframeJudgeInput({
        image: await img(c.image),
        params: c.params ?? {},
        sheets: await Promise.all((c.sheets ?? []).map(async (s) => ({ params: { description: s.description, kind: s.kind }, image: await img(`${c.id.split("/")[0]}/${s.file}`) }))),
        ...(c.location ? { location: { params: c.location, ...(c.location.file ? { image: await img(`${c.id.split("/")[0]}/${c.location.file}`) } : {}) } } : {}),
        ...(c.previous ? { previous: await img(c.previous) } : {}),
        model,
      });
      const { input, planned } = (ref ?? kf)!;
      // v16: a keyframe's animals come from the separate no-plan body count (countBodies), as in the gate. It is
      // asked only by cases that expect an animal problem; a case expecting nothing else skips the big judge
      // (its answers cannot change an animal problem), to save free quota.
      const counts = !!kf && "animalHard" in c.expect;
      const countOnly = counts && Object.keys(c.expect).every((k) => k === "animalHard");
      let gate: string[];
      let v: ShotVerdict;
      try {
        const counted = counts ? await judgeWithRetry(() => countBodies(llm, kf!.count)) : undefined;
        if (countOnly) {
          v = { score: "green", sameFace: 10, outfitMatches: true, settingConsistent: true, reason: "body count only", medium: "photograph", criteria: {} as ShotVerdict["criteria"], people: counted!.people, samePersonRepeated: false, ...bodyCountFields(counted!), model };
          gate = animalGateProblems(v, kf!.gateOpts);
        } else {
          const judged = await judgeWithRetry(async () => withGazeVote(llm, input, await judgeShot(llm, input))); // product path: flash-lite gaze = 2-of-3 vote
          v = counted ? withBodyCount(judged, counted) : judged;
          gate = ref ? referenceGateProblems(v, ref) : keyframeGateProblems(v, planned, kf!.gateOpts);
        }
      } catch (err) {
        const msg = String((err as Error).message).slice(0, 200);
        for (const check of Object.keys(c.expect)) rows.push({ case: c.id, model, check, asserted: false, unavailable: msg });
        console.log(`UNAVAILABLE ${c.id} · ${model}: ${msg}`);
        continue;
      }
      const answers = { people: v.people, samePersonRepeated: v.samePersonRepeated, objects: (v as { objects?: unknown }).objects, animals: (v as { animals?: unknown }).animals, creatures: (v as { creatures?: unknown }).creatures, checks: v.checks, gate, model: v.model };
      for (const [check, want] of Object.entries(c.expect) as [keyof Expect, Expect[keyof Expect]][]) {
        const miss = missOf(v, check, want, planned, gate);
        const asserted = !c.disputed && (check === "gaze" || check === "gate" || check === "animalHard" || model === PRODUCT_JUDGE);
        rows.push({ case: c.id, model, check, ok: !miss, asserted, ...(miss ? { miss } : {}), answers });
        console.log(`${miss ? "MISS" : "ok  "} ${asserted ? "" : "(recorded) "}${c.id} · ${model} · ${check}${miss ? ` · ${miss}` : ""}${!miss && (check === "gate" || check === "animalHard") ? ` · gate: ${gate.length ? gate.join("; ") : "passed"}` : ""}`);
      }
    }
    const out = resolve(process.cwd(), "../../out/judge-regressions");
    await mkdir(out, { recursive: true });
    const file = join(out, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    await writeFile(file, JSON.stringify({ calls, models, rows }, null, 2));
    console.log(`judge calls answered: ${calls} · unavailable: ${rows.filter((r) => r.unavailable).length} · results: ${file}`);
    expect(rows.filter((r) => r.asserted && r.ok === false).map((r) => `${r.case} · ${r.model} · ${r.miss}`)).toEqual([]);
  }, 3_600_000);
});
