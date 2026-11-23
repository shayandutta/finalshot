import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { CLIP_CHECK_SYSTEM, findFixtures, FixtureTransport, LlmClient, type LlmRequest, type LlmTransport } from "@frameloop/llm";
import { describe, expect, it } from "vitest";
import { END_MARGIN_SEC, extractFrames, frameTimes } from "../media/frames";
import { CLIP_FRAMES, clipFailed, clipJudgeInput } from "./clipCheck";
import { judgeShot } from "./judge";
import { clipJudgeRecord, stored, takeAxes, takeCheckOf, type ClipCheck } from "./processor";

const run = promisify(execFile);

describe("clip frame sampling (Desert Sunset item 4)", () => {
  it("samples 5 frames: start, 25%, 50%, 75%, end (the end pulled back to a frame that exists)", () => {
    expect(CLIP_FRAMES).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(frameTimes(5, CLIP_FRAMES)).toEqual([0, 1.25, 2.5, 3.75, 5 - END_MARGIN_SEC]);
    // Desert Sunset sh7: 65 frames at 16 fps
    expect(frameTimes(4.0625, CLIP_FRAMES)).toEqual([0, 1.016, 2.031, 3.047, 3.963]);
  });

  it("very short clips: still 5 timestamps, in order, never past the end or below 0", () => {
    const t = frameTimes(0.3, CLIP_FRAMES);
    expect(t).toHaveLength(5);
    expect(t).toEqual([0, 0.075, 0.15, 0.2, 0.2]);
    expect(frameTimes(0.05, CLIP_FRAMES)).toEqual([0, 0, 0, 0, 0]); // shorter than the end margin: the first frame
    for (const d of [0.01, 0.1, 0.11, 1, 2.5]) {
      const ts = frameTimes(d, CLIP_FRAMES);
      expect(ts.every((x, i) => x >= 0 && x <= d && (i === 0 || x >= ts[i - 1]!))).toBe(true);
    }
  });

  it("clamps fractions outside 0..1 and refuses a clip without a length", () => {
    expect(frameTimes(2, [-0.5, 1.5])).toEqual([0, 1.9]);
    expect(() => frameTimes(0, CLIP_FRAMES)).toThrow(/bad duration/);
    expect(() => frameTimes(Number.NaN, CLIP_FRAMES)).toThrow(/bad duration/);
  });

  it("extracts 5 real frames from a 0.25 s clip (ffmpeg)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "fl-clip-"));
    try {
      const f = join(dir, "short.mp4");
      await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=s=64x64:r=16:d=0.25", "-pix_fmt", "yuv420p", f]);
      const frames = await extractFrames(await readFile(f), CLIP_FRAMES);
      expect(frames).toHaveLength(5);
      for (const png of frames) expect(png.subarray(1, 4).toString()).toBe("PNG");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

/** Desert Sunset sh7's plan facts: Rider (person) + Camel (animal). */
const ctx = {
  frames: Array.from({ length: 5 }, (_, i) => Buffer.from(`frame${i}`)),
  keyframe: { params: { action: "The rider gazes steadily ahead into the desert expanse.", firstFrame: "Close shot, eye-level", people: 1 } },
  sheets: [
    { params: { description: "Rider: A solitary traveler.", kind: "person" }, image: Buffer.from("rider") },
    { params: { description: "Camel: A sturdy single-humped camel.", kind: "animal" }, image: Buffer.from("camel") },
  ],
  location: { params: { description: "Dunes" }, image: Buffer.from("place") },
  otherShots: [Buffer.from("kf1")],
};

describe("clipJudgeInput", () => {
  it("asks the clip check for the shot's people AND animals, on the 5 sampled frames", () => {
    const input = clipJudgeInput(ctx);
    expect(input.clip).toEqual({ frames: 5, fractions: CLIP_FRAMES, subjects: [{ name: "Rider", kind: "person", count: 1 }, { name: "Camel", kind: "animal", count: 1 }] });
    expect(input.gaze).toBe("nobody looks into the camera");
    expect(input.frames).toHaveLength(5);
    expect(input.characters).toEqual(["Rider: A solitary traveler.", "Camel: A sturdy single-humped camel."]);
  });
  it("B3 identity lock: the clip's main person (people only) is compared with the character sheet", () => {
    expect(clipJudgeInput(ctx).identityLock).toEqual(["Rider: A solitary traveler"]);
    expect(clipJudgeInput({ ...ctx, sheets: [ctx.sheets[1]!] }).identityLock).toBeUndefined();
  });
  it("an empty landscape plans nobody", () => {
    expect(clipJudgeInput({ ...ctx, sheets: [], keyframe: { params: { action: "The sun dips.", people: 0 } } }).clip?.subjects).toEqual([]);
  });
});

/** A fake judge transport: the continuity reply, then the clip reply (by system prompt). No network. */
function fakeLlm(clip: unknown, models = { continuity: "gemini-3.5-flash-lite", clip: "gemini-3.5-flash-lite" }) {
  const calls: LlmRequest[] = [];
  const continuity = {
    medium: "photograph", mediumConsistent: true, people: 1, samePersonRepeated: false, interior: false,
    checks: Object.fromEntries(["photograph", "peopleCount", "cameraSize", "pose", "action", "setting", "identity", "outfit", "anatomy"].map((c) => [c, { answer: "yes", reason: "fine" }])),
    reason: "consistent",
  };
  const transport: LlmTransport = {
    name: "fake",
    complete: async (req) => {
      calls.push(req);
      const isClip = req.system === CLIP_CHECK_SYSTEM;
      return { text: JSON.stringify(isClip ? clip : continuity), inputTokens: 0, outputTokens: 0, model: isClip ? models.clip : models.continuity };
    },
  } as LlmTransport;
  return { llm: new LlmClient(transport), calls };
}
const animal = (head: string) => ({ looksLike: "camel", head, body: "brown", headMatchesBody: head === "not visible" ? "not visible" : "yes" });
const reply = (heads: string[], people = [1, 1, 1, 1, 1]) => ({
  frames: heads.map((h, i) => ({ people: people[i], animals: [animal(h)], note: "" })),
  sameKind: { answer: "yes", reason: "same" }, bodiesIntact: { answer: "yes", reason: "intact" },
});

describe("judgeShot on a clip: continuity call + clip-over-time call", () => {
  it("a head in a new colour in the last frame fails the clip (red), judged-by recorded", async () => {
    const { llm, calls } = fakeLlm(reply(["not visible", "not visible", "not visible", "not visible", "white and brown"]));
    const v = await judgeShot(llm, clipJudgeInput(ctx));
    expect(calls).toHaveLength(2);
    expect(calls[1]!.images).toHaveLength(5); // the clip call sees ONLY the 5 frames: no references, no plan names
    expect(calls[1]!.prompt).not.toMatch(/Camel|Rider/);
    expect(v.score).toBe("red");
    expect(clipFailed(v)).toBe(true);
    expect(v.clip?.hard[0]).toMatch(/^an animal's head appears in frame 5/);
    expect(v.clip?.model).toBe("gemini-3.5-flash-lite");
  });

  it("a clean clip stays green", async () => {
    const { llm } = fakeLlm(reply(Array(5).fill("brown head")));
    const v = await judgeShot(llm, clipJudgeInput(ctx));
    expect(v.score).toBe("green");
    expect(clipFailed(v)).toBe(false);
  });

  it("the fixture LLM (mock runs, DB-backed tests) answers both calls: a plain clip stays green, [fixture:red] stays amber (as before)", async () => {
    const llm = new LlmClient(new FixtureTransport(findFixtures()));
    const person = { ...ctx, sheets: [ctx.sheets[0]!] };
    expect((await judgeShot(llm, clipJudgeInput(person))).score).toBe("green");
    const red = clipJudgeInput({ ...person, keyframe: { params: { action: "he turns [fixture:red]", people: 1 } } });
    expect((await judgeShot(llm, red)).score).toBe("amber");
  });

  it("keyframes (no clip plan) make one call, as before", async () => {
    const { llm, calls } = fakeLlm(reply([]));
    const { clip: _c, ...keyframe } = clipJudgeInput(ctx);
    await judgeShot(llm, { ...keyframe, frames: [Buffer.from("kf")] });
    expect(calls).toHaveLength(1);
  });
});

describe("what is stored (item 8: judged by)", () => {
  const v = { score: "red" as const, sameFace: 10, outfitMatches: true, settingConsistent: true, reason: "clip: x", medium: "photograph" as const, criteria: { identity: 10, outfit: 10, setting: 10, style: 10, realism: 10, anatomy: 10, artifacts: 10 }, people: 1, samePersonRepeated: false, model: "claude-sonnet-5-5", clip: { ...reply(["brown"]), hard: ["x"], soft: [] } };
  it("the clip check goes into the criteria JSON, never a Prisma column; the model into judgeModel", () => {
    const s = stored(v as never) as Record<string, unknown>;
    expect(s).not.toHaveProperty("clip");
    expect(s).not.toHaveProperty("model");
    expect((s.criteria as { clip?: { hard: string[] } }).clip?.hard).toEqual(["x"]);
    expect(s.judgeModel).toBe("claude-sonnet-5-5");
  });
  it("the job record says who judged", () => {
    const c: ClipCheck = { verdict: v as never, cacheKey: "k", framesKeys: [], cached: false, judgedBy: "claude" };
    expect(clipJudgeRecord(c)).toMatchObject({ judgedBy: "claude", judgeModel: "claude-sonnet-5-5", frames: CLIP_FRAMES, score: "red", clipProblems: ["x"] });
  });
  it("the retake rule sees a failed clip with its hard problems; red for another reason counts as one", () => {
    const c: ClipCheck = { verdict: v as never, cacheKey: "k", framesKeys: [], cached: false, judgedBy: "claude" };
    expect(takeCheckOf(c)).toEqual({ failed: true, score: "red", hard: 1, soft: 0, reason: "clip: x", judgedBy: "claude", axes: { motion: true, artifacts: false, identity: true, startState: true, action: true } });
    const { clip: _c, ...noClip } = v;
    expect(takeCheckOf({ ...c, verdict: { ...noClip, reason: "not a photograph" } as never }).hard).toBe(1);
    expect(takeCheckOf({ ...c, verdict: { ...noClip, score: "amber" } as never }).failed).toBe(false);
  });
});

describe("B4 best-of-2: the five compared axes of one clip check", () => {
  const v = { score: "green" as const, reason: "ok", criteria: { identity: 10, firstFrame: 0.97 }, checks: { anatomy: { answer: "yes", reason: "-" }, action: { answer: "yes", reason: "-" }, identity: { answer: "yes", reason: "-" } } };
  it("all fine on a clean take; each axis fails on its own signal", () => {
    expect(takeAxes({ verdict: v as never })).toEqual({ motion: true, artifacts: true, identity: true, startState: true, action: true });
    expect(takeAxes({ verdict: v as never, motion: { fail: true } as never }).motion).toBe(false);
    expect(takeAxes({ verdict: { ...v, criteria: { ...v.criteria, firstFrame: 0.6 } } as never }).startState).toBe(false);
    expect(takeAxes({ verdict: { ...v, identityDrift: [{ item: "Mira", drift: "slight", reason: "hair" }] } as never }).identity).toBe(false);
    expect(takeAxes({ verdict: { ...v, checks: { ...v.checks, action: { answer: "no", reason: "stands still" } } } as never }).action).toBe(false);
  });
  it("identity drift is stored in the criteria JSON, never a Prisma column", () => {
    const s = stored({ ...v, sameFace: 10, outfitMatches: true, settingConsistent: true, medium: "photograph", people: 1, samePersonRepeated: false, identityDrift: [{ item: "Mira", drift: "none", reason: "same" }] } as never) as Record<string, unknown>;
    expect(s).not.toHaveProperty("identityDrift");
    expect((s.criteria as { identityDrift?: unknown[] }).identityDrift).toHaveLength(1);
  });
});
