import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { budgetHooks, createTransport, LlmClient } from "@frameloop/llm";
import type { ShotVerdict } from "@frameloop/shared";
import { describe, expect, it } from "vitest";
import { CLIP_FRAMES, clipFailed, clipJudgeInput, type ClipJudgeContext } from "./clipCheck";
import { judgeClipOverTime, judgeShot, judgeWithRetry } from "./judge";

/**
 * LIVE clip regressions (Desert Sunset review, item 4, 2026-11-22): real clip frames the clip check passed although
 * the animal's head turns into another animal mid-clip (sh7) or the rider on the animal splits into two people (sh8).
 * Each case is asked EXACTLY what the continuity processor asks (clipJudgeInput), with the frames the product samples
 * (CLIP_FRAMES -> clip-shN-f<percent>.jpg). evals/judge/regressions/clips.json says what each must do and why.
 *
 * Opt-in only (free Gemini quota): LIVE_TESTS=1 + GEMINI_API_KEY. Never Claude: the transport is Gemini only and
 * every call pins its model. One judge call per case per model (more only on repairs / 503s).
 *   CLIP_MODELS=gemini-3.5-flash-lite   CLIP_CASES=desert-sunset/sh7,desert-sunset/sh8   (narrow a run)
 *   CLIP_ONLY=1: only the clip-over-time call (1 call per case instead of 2)
 * Asserted: every case with expect "fail" fails the clip check (clipFailed). "context" cases are recorded only.
 */
const real = process.env.LIVE_TESTS === "1" && !!process.env.GEMINI_API_KEY;
const dir = resolve(process.cwd(), "../../evals/judge/regressions");
const run = promisify(execFile);
const clipOnly = process.env.CLIP_ONLY === "1";
/** A neutral continuity verdict: in CLIP_ONLY runs the clip check alone decides. */
const GREEN: ShotVerdict = { score: "green", sameFace: 10, outfitMatches: true, settingConsistent: true, reason: "consistent", medium: "photograph", criteria: { identity: 10, outfit: 10, setting: 10, style: 10, realism: 10, anatomy: 10, artifacts: 10 }, people: 1, samePersonRepeated: false };

interface Case {
  id: string; clip: string; expect?: "fail"; context?: boolean; why: string;
  keyframe: ClipJudgeContext["keyframe"];
  sheets: { file: string; description: string; kind?: string }[];
  location?: { file: string; description: string };
  otherShots?: string[];
}

/** The product judges PNG frames (extractFrames): the jpg fixtures are converted the same way. */
async function png(file: string): Promise<Buffer> {
  const { stdout } = await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", file, "-frames:v", "1", "-f", "image2", "-c:v", "png", "pipe:1"], { encoding: "buffer", maxBuffer: 64 << 20 });
  return stdout as unknown as Buffer;
}

describe.skipIf(!real)("clip regressions, Desert Sunset (real Gemini, free tier)", () => {
  it("fails the clips whose bodies change over time", async () => {
    let calls = 0;
    const llm = new LlmClient(
      createTransport({ LLM_PROVIDER: "gemini", GEMINI_API_KEY: process.env.GEMINI_API_KEY!, GEMINI_TEXT_MODEL: "gemini-3.5-flash-lite", GEMINI_VISION_MODEL: "gemini-3.5-flash-lite" } as never),
      budgetHooks({ spentUsd: async () => 0, record: async () => void calls++ }, Infinity),
    );
    const meta = JSON.parse(await readFile(join(dir, "clips.json"), "utf8")) as { models: string[]; cases: Case[] };
    const models = process.env.CLIP_MODELS?.split(",") ?? meta.models;
    const only = process.env.CLIP_CASES?.split(",");
    const img = (f: string) => png(join(dir, f));
    const rows: { case: string; model: string; frames: string[]; asserted: boolean; failed?: boolean; ok?: boolean; score?: string; reason?: string; unavailable?: string; answers?: unknown }[] = [];
    for (const model of models) for (const c of meta.cases.filter((x) => !only || only.includes(x.id))) {
      const idea = c.id.split("/")[0]!;
      const frameFiles = CLIP_FRAMES.map((f) => `${c.clip}-f${Math.round(f * 100)}.jpg`);
      const input = clipJudgeInput({
        frames: await Promise.all(frameFiles.map(img)),
        keyframe: c.keyframe,
        sheets: await Promise.all(c.sheets.map(async (s) => ({ params: { description: s.description, kind: s.kind }, image: await img(`${idea}/${s.file}`) }))),
        ...(c.location ? { location: { params: { description: c.location.description }, image: await img(`${idea}/${c.location.file}`) } } : {}),
        otherShots: await Promise.all((c.otherShots ?? []).map(img)),
        model,
      });
      const asserted = c.expect === "fail" && !c.context;
      let v: ShotVerdict;
      try {
        // CLIP_ONLY=1: only the clip-over-time call (1 call per case, under the free quota). Sound for "must fail":
        // the continuity call can only add problems; a hard clip problem makes the verdict red on its own.
        v = await judgeWithRetry(() => (clipOnly && input.clip ? judgeClipOverTime(llm, input, input.clip, GREEN) : judgeShot(llm, input)));
      } catch (err) {
        const msg = String((err as Error).message).slice(0, 200);
        rows.push({ case: c.id, model, frames: frameFiles, asserted: false, unavailable: msg });
        console.log(`UNAVAILABLE ${c.id} · ${model}: ${msg}`);
        continue;
      }
      const failed = clipFailed(v);
      const ok = c.expect === "fail" ? failed : undefined;
      const answers = { people: v.people, samePersonRepeated: v.samePersonRepeated, checks: v.checks, clip: (v as { clip?: unknown }).clip, model: v.model };
      rows.push({ case: c.id, model, frames: frameFiles, asserted, failed, ...(ok === undefined ? {} : { ok }), score: v.score, reason: v.reason, answers });
      console.log(`${ok === false ? "MISS" : ok ? "ok  " : "ctx "} ${c.id} · ${model} · ${v.score}${failed ? " (clip fails)" : " (clip passes)"} · ${v.reason} · gaze ${v.checks?.gaze?.answer ?? "-"}`);
    }
    const out = resolve(process.cwd(), "../../out/judge-regressions");
    await mkdir(out, { recursive: true });
    const file = join(out, `clips-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    await writeFile(file, JSON.stringify({ calls, clipOnly, models, rows }, null, 2));
    console.log(`judge calls answered: ${calls} · unavailable: ${rows.filter((r) => r.unavailable).length} · results: ${file}`);
    expect(rows.filter((r) => r.asserted && r.ok === false).map((r) => `${r.case} · ${r.model} · ${r.score}: ${r.reason}`)).toEqual([]);
  }, 3_600_000);
});
