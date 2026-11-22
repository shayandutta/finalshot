import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createPrisma, createStorage, enqueueContinuityJob, loadEnv } from "@frameloop/db";
import { CLIP_CHECK_VERSION, CONTINUITY_PROMPT_VERSION, FixtureTransport, GeminiTransport, LlmClient } from "@frameloop/llm";
import type { Job as BullJob } from "bullmq";
import { ProviderRegistry } from "@frameloop/providers";
import { Redis } from "ioredis";
import pino from "pino";
import type { Deps } from "../deps";
import { handleContinuity, processContinuity } from "./processor";

/**
 * Milestone 6 acceptance: real ffmpeg frames, real MinIO, test database,
 * fixture LLM. Mock videos get badges; a re-run uses the cache (no new LLM call).
 */
loadEnv();
const run = promisify(execFile);
const prisma = createPrisma();
const redis = new Redis(process.env.REDIS_URL!);
const userId = `continuity-test-${randomUUID()}`;
const llm = new LlmClient(new FixtureTransport(join(process.cwd(), "../../fixtures/llm")), {
  afterCall: async (call) => void (await prisma.llmCall.create({ data: call })),
});
const deps: Deps = {
  prisma,
  redis,
  storage: createStorage(process.env as never),
  registry: new ProviderRegistry("mock"),
  llm,
  logger: pino({ level: "silent" }),
};

/** Small test media made with ffmpeg (lavfi sources need no input files). */
async function media(source: string, ext: "png" | "mp4"): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "fl-test-"));
  const out = join(dir, `x.${ext}`);
  const args = ext === "png" ? ["-f", "lavfi", "-i", source, "-frames:v", "1", out] : ["-f", "lavfi", "-i", source, "-pix_fmt", "yuv420p", out];
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);
  const bytes = await readFile(out);
  await rm(dir, { recursive: true, force: true });
  return bytes;
}

/** char + location -> keyframe -> video, all with outputs in MinIO. Returns the video node id. */
async function shot(action: string, videoSource: string, keyframeSource = videoSource) {
  const project = await prisma.project.create({ data: { userId, title: "continuity" } });
  const node = async (type: "character_sheet" | "location_ref" | "shot_keyframe" | "shot_video", params: object, bytes: Buffer, ext: string) => {
    const n = await prisma.node.create({ data: { projectId: project.id, type, params, provider: "mock", modelId: "mock:x", seed: 1, status: "succeeded", outputHash: "h" } });
    const key = `projects/${project.id}/nodes/${n.id}/test.${ext}`;
    await deps.storage.put(key, bytes, ext === "png" ? "image/png" : "video/mp4");
    return prisma.node.update({ where: { id: n.id }, data: { outputKey: key } });
  };
  const char = await node("character_sheet", { description: "woman, red jacket" }, await media("color=c=red:s=320x240", "png"), "png");
  const loc = await node("location_ref", { description: "rooftop" }, await media("color=c=blue:s=320x240", "png"), "png");
  // an i2v clip starts on its keyframe: by default the keyframe IS the clip's first frame
  const kf = await node("shot_keyframe", { action, camera: "wide" }, await media(keyframeSource, "png"), "png");
  const vid = await node("shot_video", { motionPrompt: "push in", durationSec: 2 }, await media(videoSource, "mp4"), "mp4");
  await prisma.edge.createMany({
    data: [
      { projectId: project.id, fromNodeId: char.id, toNodeId: kf.id },
      { projectId: project.id, fromNodeId: loc.id, toNodeId: kf.id },
      { projectId: project.id, fromNodeId: kf.id, toNodeId: vid.id },
    ],
  });
  return { projectId: project.id, videoId: vid.id };
}

const check = async (s: { projectId: string; videoId: string }) => {
  const jobId = await prisma.$transaction((tx) =>
    enqueueContinuityJob(tx, { projectId: s.projectId, nodeId: s.videoId, inputHash: "h", provider: "fixture", idempotencyKey: randomUUID() }),
  );
  return { jobId, verdict: await processContinuity(deps, jobId) };
};
const llmCalls = (projectId: string) => prisma.llmCall.count({ where: { projectId, purpose: "continuity" } });

beforeAll(async () => {
  await prisma.user.create({ data: { id: userId, name: "continuity test" } });
});
afterAll(async () => {
  await prisma.project.deleteMany({ where: { userId } });
  await prisma.user.delete({ where: { id: userId } });
  await Promise.all([prisma.$disconnect(), redis.quit()]);
});

describe("continuity checker", () => {
  it("a mock video gets a green badge, stored with its five frames, criteria, judge version and who judged", async () => {
    const s = await shot("she looks over the edge", "testsrc=s=320x240:d=2");
    const { jobId, verdict } = await check(s);
    expect(verdict?.score).toBe("green");
    expect(await llmCalls(s.projectId)).toBe(2); // the continuity call + the clip-over-time call (item 4)

    const result = await prisma.continuityResult.findFirstOrThrow({ where: { jobId } });
    expect(result.framesKeys).toHaveLength(5);
    expect(result.judgeVersion).toBe(`${CONTINUITY_PROMPT_VERSION}+${CLIP_CHECK_VERSION}`);
    expect(result.judgeModel).toBe("fixture:default");
    expect((await prisma.job.findUniqueOrThrow({ where: { id: jobId } })).request).toMatchObject({ judgedBy: "fixture:default", frames: [0, 0.25, 0.5, 0.75, 1] }); // item 8
    expect(result.medium).toBe("photograph");
    expect(result.criteria).toMatchObject({ identity: 10, outfit: 10, checks: { identity: { answer: "yes" } } }); // judge v3: yes/no, stored with derived criteria
    expect((await prisma.job.findUniqueOrThrow({ where: { id: jobId } })).status).toBe("succeeded");
  });

  it("re-running on the same frames uses the cache: no new LLM call", async () => {
    const s = await shot("she looks over the edge", "testsrc2=s=320x240:d=2");
    await check(s);
    const again = await check(s);
    expect(again.verdict?.score).toBe("green");
    expect(await llmCalls(s.projectId)).toBe(2); // one clip check (2 calls), then a cache hit
    expect(await prisma.continuityResult.count({ where: { nodeId: s.videoId } })).toBe(2);
  });

  it("a drifted shot (face and outfit wrong) is amber, naming the first failing check", async () => {
    // judge v3: red is only for hard fails (medium, people count, indoor/outdoor, duplicates)
    const s = await shot("he turns [fixture:red]", "smptebars=s=320x240:d=2");
    const { verdict } = await check(s);
    expect(verdict).toMatchObject({ score: "amber", sameFace: 3, outfitMatches: false });
    expect(verdict?.reason).toBe("face: different face, raincoat missing");
  });

  it("a mocked 429 that outlasts the retries parks the shot in waiting_quota (not failed) until the provider's retry time", async () => {
    const s = await shot("she looks over the edge", "mandelbrot=s=320x240:r=10,trim=duration=2"); // own frames: no cache hit
    const quotaBody = '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","details":[{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"120s"}]}}';
    const limited = new LlmClient(new GeminiTransport({
      apiKey: "k", textModel: "lite", visionModel: "flash",
      generateContent: async () => { throw Object.assign(new Error(quotaBody), { status: 429 }); },
      sleep: async () => undefined,
    }));
    const jobId = await prisma.$transaction((tx) =>
      enqueueContinuityJob(tx, { projectId: s.projectId, nodeId: s.videoId, inputHash: "h", provider: "gemini", idempotencyKey: randomUUID() }),
    );
    let delayedUntil = 0;
    const bull = { data: { jobId }, attemptsMade: 2, opts: { attempts: 3 }, moveToDelayed: async (ts: number) => void (delayedUntil = ts) } as unknown as BullJob<{ jobId: string }>;
    const before = Date.now();
    await expect(handleContinuity({ ...deps, llm: limited }, bull, "token")).rejects.toThrow("movedToDelayed"); // BullMQ re-runs it later: BullMQ re-runs it later
    const job = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.status).toBe("waiting_quota"); // even on the last attempt: never "failed" for a quota error
    expect(job.error).toMatch(/quota/i);
    expect(delayedUntil - before).toBeGreaterThanOrEqual(120_000);
    expect(delayedUntil - before).toBeLessThan(130_000);
  });

  it("a clip that does not start from its keyframe is red without asking the LLM's opinion (programmatic check)", async () => {
    const s = await shot("she looks over the edge", "rgbtestsrc=s=320x240:d=2", "color=c=green:s=320x240");
    const { verdict } = await check(s);
    expect(verdict?.score).toBe("red");
    expect(verdict?.reason).toMatch(/^doesn't start from its keyframe \(first-frame match 0\.\d+\)/);
  });
});

