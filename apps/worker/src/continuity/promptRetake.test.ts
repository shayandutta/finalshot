import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CLIP_PICK_SYSTEM, findFixtures, LlmClient, PROMPT_REWRITE_SYSTEM, QuotaExceededError, UnsupportedInputError, type LlmRequest, type LlmTransport } from "@frameloop/llm";
import { compileKlingPrompt, compileSeedancePrompt, compileVideoPrompt, resolveSpec, ShotListSchema, type ShotList } from "@frameloop/shared";
import { describe, expect, it } from "vitest";
import { actionOf, faultsOf, knownProblems, pickClipTake, PICK_FRAMES, promptRetakeOn, retakePrompt, rewriteFamily, rewriteVideoPrompt, rewrittenParams, RETAKE_NEGATIVES_MAX } from "./promptRetake";
import { bestOfTwo, retakeOnce, type TakeCheck } from "./retake";
import { applyVideoFaults } from "./videoJudge";

/** Harness 1129 item 2 (PROMPT_RETAKE=1): the VISTA-style retake, with fake transports and saved replies ($0, no network). */

/** Replies invented for these tests: fixtures/llm/reconstructed/*.json, labelled "reconstructed" (no real reply existed). */
const fixture = (name: string) => readFileSync(join(findFixtures(), "reconstructed", `${name}.json`), "utf8");
const REWRITE = fixture("prompt-rewrite");
const PICK = fixture("clip-pick");
const BODY_BREAK = JSON.parse(fixture("video-judge-body-break")) as { faults: Parameters<typeof applyVideoFaults>[1] };

/** A fake LLM answering by system prompt; every request kept. */
function fakeLlm(answer: (req: LlmRequest) => string | Error, onInvalid?: (r: { text: string; errors: string[] }) => void) {
  const calls: LlmRequest[] = [];
  const transport: LlmTransport = { name: "fake", complete: async (req) => {
    calls.push(req);
    const a = answer(req);
    if (a instanceof Error) throw a;
    return { text: a, inputTokens: 0, outputTokens: 0, model: "gemini-3.5-flash" };
  } };
  return { llm: new LlmClient(transport, onInvalid ? { onInvalid } : {}), calls };
}

/** A fictional shot (no real people), resolved as the planner stores it on the shot_video node. */
const list: ShotList = ShotListSchema.parse({
  title: "Fixtures",
  characters: [{ id: "c1", name: "Mira", description: "Mira, a fictional rider", appearance: { face: "oval face", hair: "short dark hair", build: "average", outfit: "a sand-coloured robe", footwear: "leather boots", accessories: [] } }],
  subjects: [],
  locations: [{ id: "l1", name: "Dunes", description: "open dunes of fine sand", interior: false, light: "low warm sunset light" }],
  shots: [{ order: 1, id: "s1", characterIds: ["c1"], subjectIds: [], locationId: "l1", firstFrame: "frame", action: "Mira rides the camel across the dunes", camera: "wide", angle: "eye_level", facing: "side", cameraMove: "tracking", weight: 2, durationSec: 5, motion: "live", spec: { size: "wide", move: "track_beside" } }],
  specVersion: 2,
});
const spec = resolveSpec(list, list.shots[0]!);
const params = { motionPrompt: "Mira rides the camel across the dunes", spec, durationSec: 5, cameraMove: "tracking" } as Record<string, unknown>;

const failed = (reason = "clip: body break"): TakeCheck => ({ failed: true, score: "red", hard: 1, soft: 0, reason, judgedBy: "gemini" });
const pass: TakeCheck = { failed: false, score: "green", hard: 0, soft: 0, reason: "ok", judgedBy: "gemini" };

describe("PROMPT_RETAKE flag", () => {
  it("off unless PROMPT_RETAKE=1", () => {
    expect(promptRetakeOn({})).toBe(false);
    expect(promptRetakeOn({ PROMPT_RETAKE: "1" })).toBe(true);
  });
});

describe("flags off: the retake rule exactly as before (no pick option = no new fields, no extra call)", () => {
  it("retakeOnce: both failed -> the rule, the result has no `picked`", async () => {
    let n = 0;
    const r = await retakeOnce("t1", async () => (n++ === 0 ? failed() : { ...failed(), hard: 2 }), async () => "t2");
    expect(r).toEqual({ kept: "t1", keptTake: 1, retook: true, flagged: true, checks: [failed(), { ...failed(), hard: 2 }] });
  });
  it("bestOfTwo: the rule, no `picked`", async () => {
    const r = await bestOfTwo("t1", async (_t, n) => (n === 1 ? pass : { ...pass, soft: 1 }), async () => "t2");
    expect(r).toEqual({ kept: "t1", keptTake: 1, retook: true, flagged: false, checks: [pass, { ...pass, soft: 1 }], other: "t2", otherTake: 2 });
  });
  it("the node's own params build the same prompt as before (no rewrite applied)", () => {
    expect(compileKlingPrompt(spec, { action: String(params.motionPrompt) })).toEqual(compileKlingPrompt(spec, { action: "Mira rides the camel across the dunes" }));
  });
});

describe("what the rewriter is told (pure)", () => {
  it("the video judge's timestamped faults when there are any", () => {
    const v = applyVideoFaults({ score: "green", reason: "ok" } as never, BODY_BREAK.faults);
    expect(faultsOf({ verdict: v } as never)).toEqual(BODY_BREAK.faults.map((f) => ({ type: f.type, start: f.start, end: f.end, severity: f.severity, what: f.what, fix: f.fix })));
  });
  it("else every problem line: frames clip problems, near-still, motion notes, a missed hit; red for another reason = its reason", () => {
    const v = { score: "red", reason: "clip: a head changes", clip: { hard: ["a head changes"], soft: ["count off"] } };
    expect(faultsOf({ verdict: v, motion: { fail: true, reason: "near-still" }, motionJudge: { notes: ["slow motion"] }, contact: { verdict: { landed: false, reason: "stops short" } } } as never)).toEqual([
      { severity: "hard", what: "a head changes" }, { severity: "soft", what: "count off" }, { type: "frozen", severity: "hard", what: "near-still" },
      { severity: "soft", what: "slow motion" }, { type: "action_mismatch", severity: "soft", what: "the hit did not land: stops short" },
    ]);
    expect(faultsOf({ verdict: { score: "red", reason: "doesn't start from its keyframe" } } as never)).toEqual([{ severity: "hard", what: "doesn't start from its keyframe" }]);
  });
  it("the family hint follows the adapter: kling, seedance, veo, else wan", () => {
    expect(rewriteFamily("fal-ai/kling-video/v3/pro/image-to-video")).toBe("kling");
    expect(rewriteFamily("bytedance/seedance-2.0/image-to-video")).toBe("seedance");
    expect(rewriteFamily("veo-3.1-fast")).toBe("veo");
    expect(rewriteFamily("modal:wan2.2-i2v")).toBe("wan");
    expect(actionOf(params as never)).toBe("Mira rides the camel across the dunes");
  });
});

describe("the rewritten take is built by the SAME per-model builders (no prompt rules duplicated)", () => {
  const reply = JSON.parse(REWRITE) as { action: string; avoid: string[] };
  const p = rewrittenParams(params, reply);
  it("motionPrompt = the revised action; avoid terms join spec.negatives; nothing else changes", () => {
    expect(p.motionPrompt).toBe(reply.action);
    const negs = (p.spec as { negatives: string[] }).negatives;
    expect(negs.slice(-2)).toEqual(reply.avoid);
    expect({ ...p, motionPrompt: undefined, spec: { ...(p.spec as object), negatives: undefined } }).toEqual({ ...params, motionPrompt: undefined, spec: { ...spec, negatives: undefined } });
    expect(params.motionPrompt).toBe("Mira rides the camel across the dunes"); // the node's params are not mutated
  });
  it("Kling: the revised action in the prompt, the avoid terms in the negative field", () => {
    const k = compileKlingPrompt(p.spec as typeof spec, { action: String(p.motionPrompt) });
    expect(k.prompt).toMatch(/both feet in the stirrups/);
    expect(k.negative).toMatch(/legs merging into the camel/);
  });
  it("Seedance (reference mode): the revised action, the avoid terms inline as 'No ...'", () => {
    const s = compileSeedancePrompt(p.spec as typeof spec, { action: String(p.motionPrompt), reference: true });
    expect(s).toMatch(/both feet in the stirrups/);
    expect(s).toMatch(/No .*legs merging into the camel/);
  });
  it("Wan: the revised action through compileVideoPrompt", () => {
    expect(compileVideoPrompt(p.spec as typeof spec, { action: String(p.motionPrompt) })).toMatch(/both feet in the stirrups/);
  });
  it("negatives are deduped and capped", () => {
    const many = rewrittenParams({ ...params, spec: { ...spec, negatives: Array.from({ length: 11 }, (_, i) => `n${i}`) } }, { action: "x", avoid: ["n0", "a", "b", "c"] });
    expect((many.spec as { negatives: string[] }).negatives).toHaveLength(RETAKE_NEGATIVES_MAX);
    expect(rewrittenParams({ motionPrompt: "a" }, { action: "b", avoid: ["z"] })).toEqual({ motionPrompt: "b" }); // no spec: no negatives to add
  });
});

describe("the rewriter call", () => {
  it("gets the faults with their times, the plan and the model family; a reply equal to the old line is repaired and recorded raw", async () => {
    const invalid: { text: string; errors: string[] }[] = [];
    let n = 0;
    const same = JSON.stringify({ action: "Mira rides the camel across the dunes.", avoid: [], why: "same" });
    const f = fakeLlm(() => (n++ === 0 ? same : REWRITE), (r) => invalid.push(r));
    const r = await rewriteVideoPrompt(f.llm, { plan: params as never, faults: BODY_BREAK.faults, family: "kling" });
    expect(f.calls[0]!.system).toBe(PROMPT_REWRITE_SYSTEM);
    expect(f.calls[0]!.purpose).toBe("prompt_rewrite");
    expect(f.calls[0]!.prompt).toMatch(/body break \(hard\) at 3\.4-4\.6 s: the rider's legs merge/);
    expect(f.calls[0]!.prompt).toMatch(/Planned camera move \(kept, do not write it\): track beside/);
    expect(f.calls[0]!.prompt).toMatch(/Kling \(image-to-video\)/);
    expect(invalid[0]!.text).toBe(same);
    expect(invalid[0]!.errors[0]).toMatch(/same as the last take's line/);
    expect(r.reply.action).toMatch(/stirrups/);
  });
  it("retakePrompt: a rewrite -> new params + its record; a failed rewriter (quota) -> no params, a seed-only retake, recorded", async () => {
    const ok = await retakePrompt(fakeLlm(() => REWRITE).llm, { params, fallbackReason: "clip: x", modelId: "fal-ai/kling-video/v3/pro/image-to-video" });
    expect(ok.params?.motionPrompt).toMatch(/stirrups/);
    expect(ok.record).toMatchObject({ take: 2, source: "rewrite", version: "prompt-rewrite-v1", avoid: ["legs merging into the camel", "shimmering dunes"] });
    const out = await retakePrompt(fakeLlm(() => new QuotaExceededError("out")).llm, { params, fallbackReason: "clip: x", modelId: "m" });
    expect(out.params).toBeUndefined();
    expect(out.record).toMatchObject({ source: "plan", motionPrompt: "Mira rides the camel across the dunes" });
    expect(out.record.error).toMatch(/seed-only retake/);
  });
});

describe("the pairwise pick", () => {
  const frames = async (v: Buffer, fr: number[]) => fr.map((f) => Buffer.from(`${v.toString()}@${f}`));
  const base = { a: Buffer.from("A"), b: Buffer.from("B"), action: "ride", maxBytes: 100, frames };
  it("VIDEO_JUDGE on and both fit: both whole videos, A first", async () => {
    const f = fakeLlm(() => PICK);
    const p = await pickClipTake(f.llm, { ...base, video: true });
    expect(p).toMatchObject({ take: 2, path: "video", version: "clip-pick-v1" });
    expect(f.calls[0]!.system).toBe(CLIP_PICK_SYSTEM);
    expect(f.calls[0]!.purpose).toBe("continuity"); // the judge chain
    expect(f.calls[0]!.images!.map((i) => [i.mimeType, i.data.toString()])).toEqual([["video/mp4", "A"], ["video/mp4", "B"]]);
  });
  it("VIDEO_JUDGE off, or a clip over the cap: frames of each take", async () => {
    for (const o of [{ video: false }, { video: true, maxBytes: 0 }]) {
      const f = fakeLlm(() => PICK);
      const p = await pickClipTake(f.llm, { ...base, ...o });
      expect(p.path).toBe("frames");
      expect(f.calls[0]!.images).toHaveLength(2 * PICK_FRAMES.length);
      expect(f.calls[0]!.prompt).toMatch(/Images 1-3 are frames of take A/);
    }
  });
  it("a model that cannot take video (Claude): frames", async () => {
    const f = fakeLlm((req) => (req.images?.[0]?.mimeType === "video/mp4" ? new UnsupportedInputError("claude-sonnet-5-5", "video/mp4") : PICK));
    expect((await pickClipTake(f.llm, { ...base, video: true })).path).toBe("frames");
  });
  it("known problems are passed (timestamped with the video judge)", () => {
    expect(knownProblems({ verdict: applyVideoFaults({ score: "green", reason: "" } as never, BODY_BREAK.faults) } as never)[0]).toBe("body break 3.4-4.6s: the rider's legs merge into the camel's flank");
  });
});

describe("the flow with fakes: fail -> rewrite -> retake from the new prompt -> both fail -> the pairwise judge keeps one", () => {
  it("retake: one rewrite, one retake (never a third), the judge's pick wins over the rule, the kept prompt is recorded", async () => {
    const f = fakeLlm((req) => (req.system === PROMPT_REWRITE_SYSTEM ? REWRITE : PICK));
    const made: Record<string, unknown>[] = [];
    let prompts: { take: number; source: string }[] = [];
    // take 2 has MORE hard problems: the rule would keep take 1; the pairwise judge (fixture: "B") keeps take 2
    const checks: Record<string, TakeCheck> = { t1: failed("clip: body break 3.4-4.6s"), t2: { ...failed("clip: artifact"), hard: 2 } };
    const r = await retakeOnce("t1", async (t) => checks[t]!, async (why) => {
      const rw = await retakePrompt(f.llm, { params, fallbackReason: why.reason, modelId: "fal-ai/kling-video/v3/pro/image-to-video" });
      prompts = [{ take: 1, source: "plan" }, rw.record];
      made.push(rw.params!);
      return "t2";
    }, { pick: async (a, b) => { const p = await pickClipTake(f.llm, { a: Buffer.from(a.take), b: Buffer.from(b.take), action: "ride", video: false, maxBytes: 0, frames: async () => [Buffer.from("f")] }); return { take: p.take, reason: p.reason }; } });
    expect(made).toHaveLength(1);
    expect(made[0]!.motionPrompt).toMatch(/stirrups/);
    expect(r).toMatchObject({ kept: "t2", keptTake: 2, flagged: true, picked: { by: "judge", reason: "Take A has a broken body; take B only a minor artifact." } });
    expect(prompts[r.keptTake - 1]!.source).toBe("rewrite");
    expect(f.calls.map((c) => c.system)).toEqual([PROMPT_REWRITE_SYSTEM, CLIP_PICK_SYSTEM]);
  });
  it("the retake passes: kept, no pick call; the judge errors: the rule decides", async () => {
    let picks = 0;
    const opts = { pick: async () => { picks++; throw new Error("judge down"); } };
    const passed = await retakeOnce("t1", async (t) => (t === "t1" ? failed() : pass), async () => "t2", opts);
    expect(passed).toMatchObject({ kept: "t2", flagged: false });
    expect(passed.picked).toBeUndefined();
    expect(picks).toBe(0);
    const rule = await retakeOnce("t1", async (t) => (t === "t1" ? failed() : { ...failed(), hard: 2 }), async () => "t2", opts);
    expect(rule).toMatchObject({ kept: "t1", picked: { by: "rule" } });
  });
  it("best-of-2: the second take is told why take 1 failed; the judge picks only between two passes or two fails", async () => {
    let seen: TakeCheck | null = null;
    const judge = { pick: async () => ({ take: 2 as const, reason: "B moves better" }) };
    const r = await bestOfTwo("t1", async (t) => (t === "t1" ? failed() : failed()), async (c1) => { seen = c1; return "t2"; }, judge);
    expect(seen).toEqual(failed());
    expect(r).toMatchObject({ kept: "t2", picked: { by: "judge" } });
    const mixed = await bestOfTwo("t1", async (t) => (t === "t1" ? pass : failed()), async () => "t2", judge);
    expect(mixed).toMatchObject({ kept: "t1" });
    expect(mixed.picked).toBeUndefined(); // a pass always beats a fail: no judge call
  });
});
