import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ChainTransport, CLIP_CHECK_SYSTEM, ClaudeTransport, findFixtures, LlmClient, MemoryExhaustionStore, QuotaExceededError, UnsupportedInputError, VIDEO_JUDGE_SYSTEM, VIDEO_JUDGE_VERSION, type LlmRequest, type LlmTransport } from "@frameloop/llm";
import { sha256 } from "@frameloop/shared/hash";
import { describe, expect, it } from "vitest";
import { CLIP_FRAMES, clipJudgeInput } from "./clipCheck";
import { CLIP_JUDGE_VERSION, clipCacheKey, clipJudgeRecord, takeCheckOf, type ClipCheck } from "./processor";
import { applyVideoFaults, faultsToClip, judgeClipWithVideo, videoJudgeMaxBytes, videoJudgeOn } from "./videoJudge";

/** Harness 1129 item 1 (VIDEO_JUDGE=1): the native-video clip judge, with fake transports and saved replies ($0, no network). */

/** Replies invented for these tests (no real reply existed): fixtures/llm/reconstructed/*.json, labelled "reconstructed". */
const fixture = (name: string) => readFileSync(join(findFixtures(), "reconstructed", `${name}.json`), "utf8");
const BODY_BREAK = fixture("video-judge-body-break");
const OUT_OF_RANGE = fixture("video-judge-out-of-range");

const continuity = {
  medium: "photograph", mediumConsistent: true, people: 1, samePersonRepeated: false, interior: false,
  checks: Object.fromEntries(["photograph", "peopleCount", "cameraSize", "pose", "action", "setting", "identity", "outfit", "anatomy"].map((c) => [c, { answer: "yes", reason: "fine" }])),
  reason: "consistent",
};
const clipReply = { frames: Array.from({ length: 5 }, () => ({ people: 1, animals: [], note: "" })), sameKind: { answer: "yes", reason: "same" }, bodiesIntact: { answer: "yes", reason: "intact" } };

/** A fake Gemini: the continuity reply, the frames clip reply, or the video reply (by system prompt). */
function fakeGemini(video: () => string | Error, model = "gemini-3.5-flash") {
  const calls: LlmRequest[] = [];
  const transport: LlmTransport = {
    name: "fake",
    complete: async (req) => {
      calls.push(req);
      if (req.system === VIDEO_JUDGE_SYSTEM) {
        const v = video();
        if (v instanceof Error) throw v;
        return { text: v, inputTokens: 0, outputTokens: 0, model };
      }
      return { text: JSON.stringify(req.system === CLIP_CHECK_SYSTEM ? clipReply : continuity), inputTokens: 0, outputTokens: 0, model };
    },
  };
  return { transport, calls };
}

const ctx = {
  frames: Array.from({ length: 5 }, (_, i) => Buffer.from(`frame${i}`)),
  keyframe: { params: { action: "The rider crosses the dunes on the camel.", people: 1 } },
  sheets: [{ params: { description: "Rider: A solitary traveler.", kind: "person" }, image: Buffer.from("rider") }],
  otherShots: [],
};
const video = Buffer.from("mp4-bytes");
const meta = { durationSec: 5, audio: false, cameraMove: "track_right" };

describe("VIDEO_JUDGE flag and limits", () => {
  it("off unless VIDEO_JUDGE=1; the size cap defaults to 14 MB, VIDEO_JUDGE_MAX_MB overrides", () => {
    expect(videoJudgeOn({})).toBe(false);
    expect(videoJudgeOn({ VIDEO_JUDGE: "0" })).toBe(false);
    expect(videoJudgeOn({ VIDEO_JUDGE: "1" })).toBe(true);
    expect(videoJudgeMaxBytes({})).toBe(14 * 1024 * 1024);
    expect(videoJudgeMaxBytes({ VIDEO_JUDGE_MAX_MB: "5" })).toBe(5 * 1024 * 1024);
  });
});

describe("flag off = the clip check as before", () => {
  it("the cache key without a video is the key it always was (frames + refs + CLIP_JUDGE_VERSION)", () => {
    const imgs = [Buffer.from("a"), Buffer.from("b")];
    expect(clipCacheKey(imgs)).toBe(sha256(Buffer.concat([...imgs, Buffer.from(CLIP_JUDGE_VERSION)])));
    expect(clipCacheKey(imgs, video)).not.toBe(clipCacheKey(imgs)); // the video judge never reuses a frames verdict
    expect(clipCacheKey(imgs, video)).toBe(sha256(Buffer.concat([...imgs, Buffer.from(`${CLIP_JUDGE_VERSION}+${VIDEO_JUDGE_VERSION}+${sha256(video)}`)])));
  });
  it("a frames verdict carries no faults: the take check and the job record have no video fields", () => {
    const v = { score: "red" as const, reason: "clip: x", criteria: {}, model: "m", clip: { ...clipReply, hard: ["x"], soft: [] } };
    const c: ClipCheck = { verdict: v as never, cacheKey: "k", framesKeys: [], cached: false, judgedBy: "gemini" };
    expect(takeCheckOf(c)).not.toHaveProperty("faults");
    expect(clipJudgeRecord(c)).not.toHaveProperty("videoFaults");
    expect(clipJudgeRecord(c)).not.toHaveProperty("clipJudge");
  });
});

describe("faults -> verdict (pure)", () => {
  const faults = JSON.parse(BODY_BREAK).faults;
  it("hard faults are hard problems (red), soft ones soft; a body_break makes bodiesIntact 'no'", () => {
    const clip = faultsToClip(faults, "gemini-3.5-flash");
    expect(clip.hard).toEqual(["body break 3.4-4.6s: the rider's legs merge into the camel's flank"]);
    expect(clip.soft).toEqual(["artifact 1.0-1.3s: dune ridge shimmers behind the camel"]);
    expect(clip.bodiesIntact.answer).toBe("no");
    expect(clip.sameKind.answer).toBe("yes");
    expect(clip).toMatchObject({ source: "video", model: "gemini-3.5-flash", frames: [] });
    const v = applyVideoFaults({ score: "green", reason: "ok" } as never, faults);
    expect(v).toMatchObject({ score: "red", reason: "clip: body break 3.4-4.6s: the rider's legs merge into the camel's flank" });
  });
  it("soft only: green becomes amber; none: unchanged", () => {
    expect(applyVideoFaults({ score: "green", reason: "ok" } as never, [faults[1]]).score).toBe("amber");
    expect(applyVideoFaults({ score: "green", reason: "ok" } as never, []).score).toBe("green");
  });
  it("the take check carries the faults (for the prompt rewriter) and counts them as hard / soft", () => {
    const v = applyVideoFaults({ score: "green", reason: "ok", criteria: {} } as never, faults, "gemini-3.5-flash");
    const t = takeCheckOf({ verdict: v, judgedBy: "gemini" } as never);
    expect(t).toMatchObject({ failed: true, hard: 1, soft: 1, faults });
    expect(clipJudgeRecord({ verdict: v, cacheKey: "k", framesKeys: [], cached: false, judgedBy: "gemini" })).toMatchObject({ clipJudge: VIDEO_JUDGE_VERSION, videoFaults: faults });
  });
});

describe("judgeClipWithVideo: continuity on frames, the whole clip for the over-time check", () => {
  it("sends the clip as ONE video/mp4 part with its length and plan; no references, no frames", async () => {
    const g = fakeGemini(() => BODY_BREAK);
    const r = await judgeClipWithVideo(new LlmClient(g.transport), clipJudgeInput(ctx), video, meta, { maxBytes: 1000 });
    expect(r.path).toBe("video");
    expect(g.calls).toHaveLength(2);
    expect(g.calls[0]!.images!.every((i) => i.mimeType === "image/png")).toBe(true); // the continuity call, as before
    expect(g.calls[1]!.images).toEqual([{ mimeType: "video/mp4", data: video }]);
    expect(g.calls[1]!.purpose).toBe("continuity"); // the judge chain's purpose (flash -> flash-lite -> Claude)
    expect(g.calls[1]!.prompt).toMatch(/5\.00 s long, without sound/);
    expect(g.calls[1]!.prompt).toMatch(/Planned camera move: track right/);
    expect(r.verdict.score).toBe("red");
    expect(r.verdict.clip?.faults).toHaveLength(2);
  });

  it("says when the clip has sound", async () => {
    const g = fakeGemini(() => JSON.stringify({ description: "x", hasSound: true, faults: [] }));
    await judgeClipWithVideo(new LlmClient(g.transport), clipJudgeInput(ctx), video, { ...meta, audio: true }, { maxBytes: 1000 });
    expect(g.calls[1]!.prompt).toMatch(/with a sound track/);
  });

  it("over the size limit: the frames clip check (clip-v1), no video sent", async () => {
    const g = fakeGemini(() => BODY_BREAK);
    const r = await judgeClipWithVideo(new LlmClient(g.transport), clipJudgeInput(ctx), video, meta, { maxBytes: 4 });
    expect(r).toMatchObject({ path: "frames" });
    expect(r.fallback).toMatch(/over the 0 MB video limit|video limit/);
    expect(g.calls.map((c) => c.system === CLIP_CHECK_SYSTEM)).toEqual([false, true]);
    expect(g.calls.some((c) => c.images?.some((i) => i.mimeType === "video/mp4"))).toBe(false);
    expect(r.verdict.clip?.faults).toBeUndefined();
  });

  it("an invalid reply (a fault past the clip's end, audio on a silent clip) is repaired and recorded raw", async () => {
    const invalid: { errors: string[]; text: string }[] = [];
    let n = 0;
    const g = fakeGemini(() => (n++ === 0 ? OUT_OF_RANGE : BODY_BREAK));
    const llm = new LlmClient(g.transport, { onInvalid: (r) => invalid.push(r) });
    const r = await judgeClipWithVideo(llm, clipJudgeInput(ctx), video, meta, { maxBytes: 1000 });
    expect(invalid).toHaveLength(1);
    expect(invalid[0]!.text).toBe(OUT_OF_RANGE); // raw, as received (the worker's hook appends it to out/llm/replies/<date>.jsonl)
    expect(invalid[0]!.errors.join(" ")).toMatch(/within it/);
    expect(invalid[0]!.errors.join(" ")).toMatch(/"audio" fault while "hasSound" is false/);
    expect(r.path).toBe("video");
  });

  it("quota (every link out) is not a fallback: it propagates and the job waits, as today", async () => {
    const g = fakeGemini(() => new QuotaExceededError("all out", 60_000));
    await expect(judgeClipWithVideo(new LlmClient(g.transport), clipJudgeInput(ctx), video, meta, { maxBytes: 1000 })).rejects.toBeInstanceOf(QuotaExceededError);
  });

  it("the provider refuses the video part (400): the frames clip check", async () => {
    const g = fakeGemini(() => new Error("400 INVALID_ARGUMENT: Request payload size exceeds the limit"));
    const r = await judgeClipWithVideo(new LlmClient(g.transport), clipJudgeInput(ctx), video, meta, { maxBytes: 1000 });
    expect(r).toMatchObject({ path: "frames" });
  });
});

describe("the judge chain with video: Gemini out -> Claude cannot take video -> frames on Claude", () => {
  /** A fake Anthropic client: counts calls and answers the frames calls. */
  function fakeClaude() {
    const sent: unknown[] = [];
    const client = { beta: { messages: { create: async (body: { messages: { content: { type: string; text?: string }[] }[]; system: { text: string }[] }) => {
      sent.push(body);
      const isClip = body.system[0]!.text === CLIP_CHECK_SYSTEM;
      return { content: [{ type: "text", text: JSON.stringify(isClip ? clipReply : continuity) }], usage: { input_tokens: 1, output_tokens: 1 }, model: "claude-sonnet-5-5", stop_reason: "end_turn" };
    } } } };
    return { client, sent };
  }

  it("Claude refuses the video BEFORE any API call; the chain neither marks nor counts it; the clip falls back to frames", async () => {
    const store = new MemoryExhaustionStore();
    await store.mark("gemini-3.5-flash", Date.now() + 3600_000, "test: out");
    const c = fakeClaude();
    const claude = new ClaudeTransport({ model: "claude-sonnet-5-5", client: c.client as never });
    const gemini: LlmTransport = { name: "g", complete: async () => { throw new Error("gemini must not be called: it is marked out"); } };
    const chain = new ChainTransport([{ model: "gemini-3.5-flash", transport: gemini }, { model: "claude-sonnet-5-5", transport: claude, capUsd: 3, spentUsd: () => 0 }], store);
    const llm = new LlmClient(chain);
    for (let i = 0; i < 3; i++) {
      const r = await judgeClipWithVideo(llm, clipJudgeInput(ctx), video, meta, { maxBytes: 1000 });
      expect(r.path).toBe("frames");
      expect(r.fallback).toMatch(/cannot take video\/mp4/);
    }
    // 3 clips x (continuity + frames clip check) on Claude; never a video sent to the API
    expect(c.sent).toHaveLength(6);
    expect(await store.until("claude-sonnet-5-5")).toBeFalsy(); // three refusals did not mark the paid link out
  });

  it("ClaudeTransport alone: a video part throws UnsupportedInputError, no spend", async () => {
    const c = fakeClaude();
    const claude = new ClaudeTransport({ model: "claude-sonnet-5-5", client: c.client as never });
    await expect(claude.complete({ purpose: "continuity", system: "s", prompt: "p", attempt: 0, images: [{ mimeType: "video/mp4", data: video }] })).rejects.toBeInstanceOf(UnsupportedInputError);
    expect(c.sent).toHaveLength(0);
  });
});

it("CLIP_FRAMES is untouched by the video judge (the frames fallback samples as before)", () => {
  expect(CLIP_FRAMES).toEqual([0, 0.25, 0.5, 0.75, 1]);
});
