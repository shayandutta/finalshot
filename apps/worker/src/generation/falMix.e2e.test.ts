import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createPrisma, createStorage, loadEnv } from "@frameloop/db";
import { FixtureTransport, LlmClient } from "@frameloop/llm";
import { falSpentUsd, ProviderRegistry } from "@frameloop/providers";
import { resolveSpec, ShotListSchema } from "@frameloop/shared";
import type { Job as BullJob } from "bullmq";
import { Redis } from "ioredis";
import pino from "pino";
import type { Deps } from "../deps";
import { handleGeneration } from "./processor";

/**
 * The fal "best value" route end to end on a FAKE fal (no network, $0): a hero shot goes to Seedance, a plain shot to
 * Kling 3 with audio off; each clip is costed from the real (ffmpeg-made) file, written to a temp ledger, and the job
 * succeeds with that cost. Guards against silly bugs before the first paid film.
 */
loadEnv();
const dir = mkdtempSync(join(tmpdir(), "falmix-"));
process.env.SPEND_LEDGER_FILE = join(dir, "ledger.jsonl");
process.env.CLIP_RETAKE = "0";
process.env.BEST_OF = "";
const clip = join(dir, "clip.mp4");
execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=24:duration=5", "-pix_fmt", "yuv420p", "-y", clip]);

const sent: { url: string; body: Record<string, unknown> }[] = [];
const fetchFn = (async (url: string, init?: RequestInit) => {
  if (init?.method === "POST") {
    sent.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ request_id: `req-${sent.length}` }), { status: 200 });
  }
  if (url.endsWith("/status")) return new Response(JSON.stringify({ status: "COMPLETED" }), { status: 200 });
  return new Response(JSON.stringify({ video: { url: pathToFileURL(clip).href } }), { status: 200 });
}) as unknown as typeof fetch;

const prisma = createPrisma();
const redis = new Redis(process.env.REDIS_URL!);
const userId = `falmix-test-${randomUUID()}`;
const registry = new ProviderRegistry("free", {
  paid: { fal: { key: "test-key", fetchFn }, draftModel: "bytedance/seedance-2.0/fast/image-to-video", finalModel: "bytedance/seedance-2.0/image-to-video", openai: { apiKey: "", model: "gpt-image-2", quality: "medium" }, falBudget: { capUsd: 6, spentUsd: () => falSpentUsd(process.env.SPEND_LEDGER_FILE!) } },
});
const deps: Deps = {
  prisma, redis, storage: createStorage(process.env as never), registry,
  llm: new LlmClient(new FixtureTransport(join(process.cwd(), "../../fixtures/llm"))), logger: pino({ level: "silent" }),
};

const looks = { face: "f", hair: "h", build: "b", outfit: "o", footwear: "w" };
const plan = ShotListSchema.parse({
  title: "Run", characters: [{ id: "c1", name: "Mira", description: "A woman.", appearance: looks }], subjects: [],
  locations: [{ id: "l1", name: "Lisbon street", description: "A Lisbon tram street." }],
  beats: [{ id: "b1", kind: "hook", text: "x", importance: 1 }, { id: "b2", kind: "payoff", text: "y", importance: 3 }],
  shots: [
    { id: "sh1", order: 1, beatId: "b1", characterIds: ["c1"], locationId: "l1", camera: "wide", firstFrame: "Mira walks.", action: "She walks.", durationSec: 4 },
    { id: "sh2", order: 2, beatId: "b2", characterIds: ["c1"], locationId: "l1", camera: "close", facing: "side", firstFrame: "Mira smiles.", action: "She smiles.", durationSec: 4 },
  ],
});
const specOf = (i: number, hero: boolean) => ({ ...resolveSpec(plan, plan.shots[i]!), hero });

beforeAll(async () => { await prisma.user.create({ data: { id: userId, name: "fal mix test" } }); });
afterAll(async () => {
  await prisma.project.deleteMany({ where: { userId } });
  await prisma.user.delete({ where: { id: userId } });
  await Promise.all([prisma.$disconnect(), redis.quit()]);
});

async function shot(projectId: string, params: Record<string, unknown>, estimateUsd: number) {
  const key = `falmix/${randomUUID()}.png`;
  const png = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=orange:size=1280x720", "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"]);
  await deps.storage.put(key, png, "image/png");
  const kf = await prisma.node.create({ data: { projectId, type: "shot_keyframe", params: { action: "x", camera: "wide" }, provider: "mock", modelId: "mock:image", seed: 1, status: "succeeded", approved: true, outputKey: key } });
  const vid = await prisma.node.create({ data: { projectId, type: "shot_video", params: { motionPrompt: "she turns to the window", durationSec: 4, ...params }, provider: "fal", modelId: "fal:mix", seed: 2, status: "queued" } });
  await prisma.edge.create({ data: { projectId, fromNodeId: kf.id, toNodeId: vid.id } });
  const job = await prisma.job.create({ data: { projectId, nodeId: vid.id, kind: "generation", provider: "fal:mix", costEstimate: 0, estimateUsd, inputHash: randomUUID(), idempotencyKey: randomUUID() } });
  const bull = { data: { jobId: job.id }, attemptsMade: 0, opts: { attempts: 3 }, moveToDelayed: async () => undefined } as unknown as BullJob<{ jobId: string }>;
  await handleGeneration(deps, bull);
  return prisma.job.findUniqueOrThrow({ where: { id: job.id } });
}

describe("fal:mix end to end (fake fal)", () => {
  it("hero -> Seedance 720p, plain -> Kling 3 audio off; real-clip cost on the job and in the ledger", async () => {
    const p = await prisma.project.create({ data: { userId, title: "fal mix", aspect: "16:9" } });
    const hero = await shot(p.id, { spec: specOf(1, true) }, 1.21);
    const plain = await shot(p.id, { spec: specOf(0, false) }, 0.45);
    expect(hero.status, hero.error ?? "").toBe("succeeded");
    expect(plain.status, plain.error ?? "").toBe("succeeded");
    expect(sent[0]!.url).toContain("bytedance/seedance-2.0/image-to-video");
    expect(sent[0]!.body.image_url).toMatch(/^data:image\/png;base64,/);
    expect(sent[1]!.url).toContain("fal-ai/kling-video/v3/pro/image-to-video");
    expect(sent[1]!.body.generate_audio).toBe(false);
    expect(sent[1]!.body.start_image_url).toMatch(/^data:image\/png;base64,/);
    // the fake clip is 1280x720 x 5 s: Seedance = 108 ktok x $0.014 = $1.512; Kling bills the requested 4 s = $0.448
    expect(Number(hero.costUsd)).toBeCloseTo(1.512, 2);
    expect(Number(plain.costUsd)).toBeCloseTo(0.448, 3); // Kling bills the requested 4 s, not the returned clip
    const lines = readFileSync(process.env.SPEND_LEDGER_FILE!, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => l.app)).toEqual(["fal", "fal"]);
    expect(falSpentUsd(process.env.SPEND_LEDGER_FILE!)).toBeCloseTo(1.512 + 0.448, 2);
  }, 120_000);
});
