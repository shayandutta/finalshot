import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { resetVeoAvailability, VeoClient, VertexPausedError, VeoQuotaError, type VeoApi, type VeoOperation } from "@frameloop/llm";
import { NetworkDownError, PermanentError, TransientError, type GenInput } from "@frameloop/providers";
import { applyScript, CANCELLED_BY_USER, parseScript, resolveSpec, ShotListSchema } from "@frameloop/shared";
import { premiumVideoRoute, VeoAdapter, veoAdapterFromEnv, veoFallbackRecord, veoFallsBack, VeoUnavailableError } from "./veoAdapter";

/** Part 6 premium hero. Fakes only: no Vertex call is ever made here. */
const root = join(__dirname, "../../../..");
const plan = ShotListSchema.parse(JSON.parse(readFileSync(join(root, "evals/judge/regressions/lantern/plan-good.json"), "utf8")));
const list = applyScript(plan, parseScript(readFileSync(join(root, "evals/judge/regressions/lantern/script.txt"), "utf8")));
const spec = { ...resolveSpec(list, list.shots[0]!), hero: true };

function fake(polls: (VeoOperation | Error)[], submit: VeoOperation | Error = { name: "projects/p/locations/us-central1/publishers/google/models/veo-3.1-fast-generate-001/operations/abc" }) {
  const sent: Parameters<VeoApi["generateVideos"]>[0][] = [];
  const lines: { item: string; costUsd: number }[] = [];
  const api: VeoApi = {
    generateVideos: async (p) => { sent.push(p); if (submit instanceof Error) throw submit; return submit; },
    getVideosOperation: async () => { const n = polls.shift()!; if (n instanceof Error) throw n; return n; },
  };
  const client = new VeoClient({ api, budget: { capUsd: 30, spentUsd: () => lines.reduce((a, l) => a + l.costUsd, 0), onSpend: (l) => lines.push(l) } });
  return { adapter: new VeoAdapter(client, mkdtempSync(join(tmpdir(), "veo-out-"))), sent, lines };
}
const input = (over: Partial<GenInput> = {}): GenInput => ({ nodeType: "shot_video", prompt: "WAN PROMPT", seed: 7, width: 1280, height: 720, durationSec: 5, refImages: [Buffer.from("keyframe")], params: { spec, motionPrompt: "She lifts the lantern." }, ...over });

describe("VeoAdapter", () => {
  it("image-to-video: the keyframe, the Veo prompt from the spec (camera + action + light), 5 s -> 6 s, 16:9, the negatives", async () => {
    const { adapter, sent } = fake([]);
    const { providerJobId } = await adapter.submit(input());
    expect(providerJobId).toBe("veo:6:projects/p/locations/us-central1/publishers/google/models/veo-3.1-fast-generate-001/operations/abc");
    const s = sent[0]!;
    expect(s.image.imageBytes).toBe(Buffer.from("keyframe").toString("base64"));
    expect(s.prompt).toMatch(/^Cinematic live-action shot that starts exactly on the given image/);
    expect(s.prompt).toContain("Camera: ");
    expect(s.prompt).toContain("Action: She lifts the lantern.");
    expect(s.prompt).not.toContain("WAN PROMPT");
    expect(s.config).toMatchObject({ durationSeconds: 6, aspectRatio: "16:9", generateAudio: false, resolution: "720p", seed: 7 });
  });
  it("a 4:3 film is rendered 16:9 and the request says the editor centre-crops; a retake note reaches Veo", () => {
    const { adapter } = fake([]);
    const r = adapter.describeRequest(input({ width: 960, height: 720, params: { spec, retakeNote: "slower" } })).premiumHero as Record<string, unknown>;
    expect(r).toMatchObject({ provider: "vertex", aspectRatio: "16:9", durationSec: 6, generateAudio: false, estimateUsd: 0.48 });
    expect(String(r.crop)).toMatch(/no 4:3.*centre-crops/);
    expect(String(r.veoPrompt)).toMatch(/slower\.$/);
  });
  it("without a spec (an old plan) the Wan prompt goes to Veo as it is", () => {
    expect(fake([]).adapter.plan(input({ params: {} })).prompt).toBe("WAN PROMPT");
  });
  it("poll: running, then the clip as a file:// URL with its cost; one ledger line", async () => {
    const { adapter, lines } = fake([{ done: false }, { done: true, response: { generatedVideos: [{ video: { videoBytes: Buffer.from("mp4").toString("base64") } }] } }]);
    const id = "veo:6:projects/p/operations/abc";
    expect(await adapter.getStatus(id)).toEqual({ state: "running" });
    const st = await adapter.getStatus(id);
    expect(st).toMatchObject({ state: "succeeded", costUsd: 0.48 });
    const file = fileURLToPath(st.outputUrl!);
    expect(existsSync(file) && readFileSync(file, "utf8")).toBe("mp4");
    expect(lines).toEqual([{ item: "veo veo-3.1-fast-generate-001 6s 720p (abc)", costUsd: 0.48 }]);
  });
  it("errors: refusal -> PermanentError, 5xx -> TransientError, DNS -> NetworkDownError, 429 / billing pass through", async () => {
    const err = (status: number, m: string) => Object.assign(new Error(m), { status });
    const sub = (e: Error) => fake([], e).adapter.submit(input());
    await expect(sub(err(400, "invalid argument"))).rejects.toBeInstanceOf(PermanentError);
    await expect(sub(err(500, "internal"))).rejects.toBeInstanceOf(TransientError);
    await expect(sub(Object.assign(new TypeError("fetch failed"), { cause: { code: "EAI_AGAIN" } }))).rejects.toBeInstanceOf(NetworkDownError);
    await expect(sub(err(429, "RESOURCE_EXHAUSTED"))).rejects.toBeInstanceOf(VeoQuotaError);
    await expect(sub(err(403, "billing account disabled"))).rejects.toBeInstanceOf(VertexPausedError);
  });
});

describe("hero routing", () => {
  const node = (over: Record<string, unknown> = {}, params: Record<string, unknown> = { spec }) => ({ type: "shot_video", modelId: "modal:wan22", params, ...over });
  it("only the hero close-up's Wan clip goes to Veo, only when the adapter exists", () => {
    expect(premiumVideoRoute({ node: node() }, "hero")).toEqual({ route: "veo" });
    expect(premiumVideoRoute({ node: node() }, undefined).route).toBe("wan");
    expect(premiumVideoRoute({ node: node({}, { spec: { ...spec, hero: false } }) }, "hero")).toEqual({ route: "wan" });
    expect(premiumVideoRoute({ node: node({ type: "shot_keyframe" }) }, "hero")).toEqual({ route: "wan" });
    expect(premiumVideoRoute({ node: node({ modelId: "still:ffmpeg" }) }, "hero").route).toBe("wan");
    expect(premiumVideoRoute({ node: node({}, { spec, bridge: { from: "s1", to: "s2" } }) }, "hero").route).toBe("wan");
  });
  it("re-entry: a submitted Veo job keeps polling Veo; a job that fell back stays on Wan", () => {
    expect(premiumVideoRoute({ node: node(), providerJobId: "veo:6:op" }, "hero")).toEqual({ route: "veo" });
    expect(premiumVideoRoute({ node: node(), request: { veoFallback: { reason: "x" } } }, "hero").route).toBe("wan");
    expect(premiumVideoRoute({ node: node(), providerJobId: "fc-123" }, "hero").route).toBe("wan");
  });
  it("falls back to Wan once for a failure; never for a pause, quota, network drop or cancel", () => {
    expect(veoFallsBack(new PermanentError("filtered by Veo's safety check"))).toBe(true);
    expect(veoFallsBack(new TransientError("Veo 500"))).toBe(true);
    expect(veoFallsBack(new VertexPausedError("cap", "x"))).toBe(false);
    expect(veoFallsBack(new VeoQuotaError("x"))).toBe(false);
    expect(veoFallsBack(new NetworkDownError("down", "ENOTFOUND"))).toBe(false);
    expect(veoFallsBack(new PermanentError(CANCELLED_BY_USER))).toBe(false);
  });
  it("PREMIUM_VIDEO=all: every Wan shot video goes to Veo (hero or not); bridges, keyframes and re-entry rules unchanged", () => {
    expect(premiumVideoRoute({ node: node({}, { spec: { ...spec, hero: false } }) }, "all")).toEqual({ route: "veo" });
    expect(premiumVideoRoute({ node: node({}, {}) }, "all")).toEqual({ route: "veo" });
    expect(premiumVideoRoute({ node: node({ type: "shot_keyframe" }) }, "all").route).toBe("wan");
    // portal film item 3: with "all" a bridge goes to Veo first + last frame (Wan FLF is the fallback)
    expect(premiumVideoRoute({ node: node({}, { spec, bridge: { from: "s1", to: "s2" } }) }, "all").route).toBe("veo");
    expect(premiumVideoRoute({ node: node(), request: { veoFallback: { reason: "x" } } }, "all").route).toBe("wan");
    expect(premiumVideoRoute({ node: node(), providerJobId: "fc-123" }, "all").route).toBe("wan");
  });
  it("adapter scope: PREMIUM_VIDEO=all|hero, PREMIUM_HERO=1 = hero, PREMIUM_VIDEO wins, off by default", () => {
    const v = { GEMINI_BACKEND: "vertex", GOOGLE_CLOUD_PROJECT: "p", HOME: "/nonexistent" };
    expect(veoAdapterFromEnv({ ...v, PREMIUM_VIDEO: "all" })?.scope).toBe("all");
    expect(veoAdapterFromEnv({ ...v, PREMIUM_VIDEO: "hero" })?.scope).toBe("hero");
    expect(veoAdapterFromEnv({ ...v, PREMIUM_HERO: "1" })?.scope).toBe("hero");
    expect(veoAdapterFromEnv({ ...v, PREMIUM_HERO: "1", PREMIUM_VIDEO: "off" })).toBeUndefined();
    expect(veoAdapterFromEnv({ ...v, PREMIUM_VIDEO: "all", GEMINI_BACKEND: "studio" })).toBeUndefined();
  });
  it("Veo clip lengths 4/6/8 s cover the plan: 3.5 -> 4, 5 -> 6, 7 -> 8, 10 -> 8", () => {
    const { adapter } = fake([]);
    expect([3.5, 5, 7, 10].map((d) => adapter.plan(input({ durationSec: d })).durationSec)).toEqual([4, 6, 8, 8]);
  });
  it("WORKFLOWS_PLAN Phase 2: the adapter exists whenever Veo can run (Vertex, not PREMIUM_VIDEO=off); the preset routes per job", () => {
    // was "only with PREMIUM_HERO=1": a preset now decides which clips go to Veo, so the adapter exists without the flag
    expect(veoAdapterFromEnv({ GEMINI_BACKEND: "vertex", GOOGLE_CLOUD_PROJECT: "p", HOME: "/nonexistent" })?.id).toBe("vertex:veo-3.1-fast");
    expect(veoAdapterFromEnv({ GEMINI_BACKEND: "vertex", GOOGLE_CLOUD_PROJECT: "p", HOME: "/nonexistent", PREMIUM_VIDEO: "off" })).toBeUndefined();
    expect(veoAdapterFromEnv({ PREMIUM_HERO: "1" })).toBeUndefined();
    expect(veoAdapterFromEnv({ PREMIUM_HERO: "1", GEMINI_BACKEND: "vertex", GOOGLE_CLOUD_PROJECT: "p", HOME: "/nonexistent" })?.id).toBe("vertex:veo-3.1-fast");
  });
});

describe("B5 hero tier", () => {
  it("the hero close-up goes to the tier's model; the tier rides in the job id; a non-hero clip stays on Fast", async () => {
    const sent: Parameters<VeoApi["generateVideos"]>[0][] = [];
    const lines: { item: string; costUsd: number }[] = [];
    const polls: VeoOperation[] = [{ done: true, response: { generatedVideos: [{ video: { videoBytes: Buffer.from("mp4").toString("base64") } }] } }];
    const api: VeoApi = { generateVideos: async (p) => { sent.push(p); return { name: "projects/p/operations/h1" }; }, getVideosOperation: async () => polls.shift()! };
    const client = new VeoClient({ api, budget: { capUsd: 30, spentUsd: () => 0, onSpend: (l) => lines.push(l) } });
    const adapter = new VeoAdapter(client, mkdtempSync(join(tmpdir(), "veo-tier-")), "all", "full1080");
    expect(adapter.estimateUsd(input())).toBeCloseTo(1.2);
    expect(adapter.describeRequest(input()).premiumHero).toMatchObject({ veoModel: "veo-3.1-generate-001", heroTier: "full1080", resolution: "1080p", estimateUsd: 1.2 });
    const { providerJobId } = await adapter.submit(input());
    expect(providerJobId).toBe("veo:6:full1080:projects/p/operations/h1");
    expect(sent[0]).toMatchObject({ model: "veo-3.1-generate-001", config: { resolution: "1080p" } });
    expect(await adapter.getStatus(providerJobId)).toMatchObject({ state: "succeeded", costUsd: 1.2 });
    expect(lines[0]!.item).toBe("veo veo-3.1-generate-001 6s 1080p (h1)");
    const notHero = input({ params: { spec: { ...spec, hero: false } } });
    expect(adapter.estimateUsd(notHero)).toBeCloseTo(0.48);
    expect((await adapter.submit(notHero)).providerJobId).toBe("veo:6:projects/p/operations/h1");
  });
  it("HERO_TIER is read from the env (default fast)", () => {
    const env = { GEMINI_BACKEND: "vertex", GOOGLE_CLOUD_PROJECT: "p", HOME: "/nonexistent", PREMIUM_VIDEO: "hero" };
    expect(veoAdapterFromEnv(env)?.heroTier).toBe("fast");
    expect(veoAdapterFromEnv({ ...env, HERO_TIER: "full" })?.heroTier).toBe("full");
  });
});

describe("portal film item 3: Veo first + last frame bridges", () => {
  const flf = { nodeType: "shot_video" as const, prompt: "The world around the blue door and Mira transforms smoothly into Snow Forest.", seed: 9, width: 1280, height: 720, durationSec: 3, refImages: [], params: { bridge: { from: "sh1", to: "sh2", kind: "world_swap" } }, first: Buffer.from("A last"), last: Buffer.from("B first") };
  it("submits A's last frame as the image and B's keyframe as config.lastFrame, 3 s -> 4 s, the bridge prompt as it is", async () => {
    const { adapter, sent } = fake([]);
    const { providerJobId } = await adapter.submitFirstLastFrame(flf);
    expect(providerJobId).toBe("veo:4:flf:projects/p/locations/us-central1/publishers/google/models/veo-3.1-fast-generate-001/operations/abc");
    const s = sent[0]!;
    expect(s.image.imageBytes).toBe(Buffer.from("A last").toString("base64"));
    expect(s.config.lastFrame).toEqual({ imageBytes: Buffer.from("B first").toString("base64"), mimeType: "image/png" });
    expect(s.prompt).toBe(flf.prompt);
    expect(s.config).toMatchObject({ durationSeconds: 4, aspectRatio: "16:9" });
    expect(adapter.describeFirstLastFrame(flf).premiumBridge).toMatchObject({ firstAndLastFrame: true, durationSec: 4, estimateUsd: 0.32 });
  });
  it("WORKFLOWS_PLAN §4c: a transition film's bridge sends Veo's negative prompt and runs on the full tier (the tier rides in the job id)", async () => {
    const { adapter, sent } = fake([]);
    const { providerJobId } = await adapter.submitFirstLastFrame({ ...flf, negativePrompt: "an extra person, a duplicate of the person", tier: "full" });
    expect(providerJobId).toMatch(/^veo:4:full:flf:/);
    expect(sent[0]!.config.negativePrompt).toBe("an extra person, a duplicate of the person");
    expect(sent[0]!.model).toBe("veo-3.1-generate-001");
    expect(adapter.describeFirstLastFrame({ ...flf, tier: "full", negativePrompt: "x" }).premiumBridge).toMatchObject({ tier: "full", negativePrompt: "x", estimateUsd: 0.8 });
    // without them (every other film): exactly as before
    const plain = fake([]);
    await plain.adapter.submitFirstLastFrame(flf);
    expect(plain.sent[0]!.config.negativePrompt).toBeUndefined();
  });
  it("a plain clip never sends lastFrame", async () => {
    const { adapter, sent } = fake([]);
    await adapter.submit(input());
    expect(sent[0]!.config.lastFrame).toBeUndefined();
  });
  it("poll of a bridge job: 4 s charged once, the ledger line says it was a first+last frame bridge", async () => {
    const { adapter, lines } = fake([{ done: true, response: { generatedVideos: [{ video: { videoBytes: Buffer.from("mp4").toString("base64") } }] } }]);
    const st = await adapter.getStatus("veo:4:flf:projects/p/operations/xyz");
    expect(st).toMatchObject({ state: "succeeded", costUsd: 0.32 });
    expect(lines).toEqual([{ item: "veo veo-3.1-fast-generate-001 4s 720p first+last frame bridge (xyz)", costUsd: 0.32 }]);
  });
  it("the cap refuses a bridge that would pass VERTEX_MAX_USD (before any submit)", async () => {
    const sent: unknown[] = [];
    const api: VeoApi = { generateVideos: async (p) => { sent.push(p); return { name: "op" }; }, getVideosOperation: async () => ({ done: false }) };
    const client = new VeoClient({ api, budget: { capUsd: 0.3, spentUsd: () => 0, onSpend: () => {} } });
    await expect(new VeoAdapter(client).submitFirstLastFrame(flf)).rejects.toBeInstanceOf(VertexPausedError);
    expect(sent).toHaveLength(0);
  });
});

describe("item 0: Veo model unavailable -> Wan once, the reason on the job", () => {
  it("a probe that says not found: the adapter throws VeoUnavailableError (a PermanentError), no generation sent; it falls back", async () => {
    resetVeoAvailability();
    const { adapter, sent } = fake([]);
    (adapter as unknown as { client: { opts: { api: VeoApi } } }).client.opts.api.getModel = async () => { throw Object.assign(new Error("Publisher Model veo-3.1-fast-generate-001 was not found"), { status: 404 }); };
    const err = await adapter.submit(input()).catch((e: Error) => e);
    expect(err).toBeInstanceOf(VeoUnavailableError);
    expect(err).toBeInstanceOf(PermanentError);
    expect(sent).toHaveLength(0);
    expect(veoFallsBack(err)).toBe(true);
    const rec = veoFallbackRecord(err, new Date("2026-11-25T00:00:00Z"));
    expect(rec).toEqual({ reason: expect.stringMatching(/veo-3.1-fast-generate-001 unavailable/), at: "2026-11-25T00:00:00.000Z", unavailable: true });
    // the job's record then routes this shot to Wan (once; never back to Veo)
    expect(premiumVideoRoute({ node: { type: "shot_video", modelId: "modal:wan", params: { spec } }, request: { veoFallback: rec } }, "hero")).toMatchObject({ route: "wan" });
    resetVeoAvailability();
  });
  it("an ordinary failure's record has no unavailable flag", () => {
    expect(veoFallbackRecord(new PermanentError("filtered"))).not.toHaveProperty("unavailable");
  });
});
