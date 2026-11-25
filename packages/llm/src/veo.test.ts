import { beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cachedVeoAvailability, isVeoModelUnavailable, premiumHeroOn, premiumVideoMode, resetVeoAvailability, VeoClient, veoAspect, veoCostUsd, veoDurationSec, VeoError, VeoQuotaError, veoVertexFromEnv, type VeoApi, type VeoOperation } from "./veo";
import { appendVeoSpend, vertexSpentUsd, VertexPausedError } from "./vertexSpend";

/** A fake Vertex: records the request, answers with the given operations in turn. No real call anywhere. */
function fakeApi(polls: (VeoOperation | Error)[], submit: VeoOperation | Error = { name: "projects/p/locations/us-central1/publishers/google/models/veo-3.1-fast-generate-001/operations/op1" }) {
  const sent: Parameters<VeoApi["generateVideos"]>[0][] = [];
  const api: VeoApi = {
    generateVideos: async (p) => { sent.push(p); if (submit instanceof Error) throw submit; return submit; },
    getVideosOperation: async () => { const n = polls.shift()!; if (n instanceof Error) throw n; return n; },
  };
  return { api, sent };
}
const budget = (spent = 0, cap = 30) => { const lines: { item: string; costUsd: number }[] = []; return { lines, b: { capUsd: cap, spentUsd: () => spent + lines.reduce((a, l) => a + l.costUsd, 0), onSpend: (l: { item: string; costUsd: number }) => lines.push(l) } }; };
const png = Buffer.from("fake-png");
const done = (bytes = "clip"): VeoOperation => ({ done: true, response: { generatedVideos: [{ video: { videoBytes: Buffer.from(bytes).toString("base64"), mimeType: "video/mp4" } }] } });

describe("Veo price, duration, aspect", () => {
  it("prices from the official table: 720p video only $0.08/s, audio $0.10/s, 1080p $0.10 / $0.12", () => {
    expect(veoCostUsd("veo-3.1-fast-generate-001", 6, "720p", false)).toBeCloseTo(0.48);
    expect(veoCostUsd("veo-3.1-fast-generate-001", 6, "720p", true)).toBeCloseTo(0.6);
    expect(veoCostUsd("veo-3.1-fast-generate-001", 8, "1080p", false)).toBeCloseTo(0.8);
    expect(veoCostUsd("unknown-veo", 4, "720p", false)).toBeCloseTo(0.32);
  });
  it("durations are 4, 6 or 8 s: the shortest that covers the shot", () => {
    expect([undefined, 2, 4, 4.5, 5, 6, 7, 12].map(veoDurationSec)).toEqual([4, 4, 4, 6, 6, 6, 8, 8]);
  });
  it("aspect: portrait -> 9:16; 16:9 as is; 4:3 and 1:1 rendered 16:9 with a crop note", () => {
    expect(veoAspect(1280, 720)).toEqual({ aspectRatio: "16:9" });
    expect(veoAspect(720, 1280)).toEqual({ aspectRatio: "9:16" });
    expect(veoAspect(960, 720).aspectRatio).toBe("16:9");
    expect(veoAspect(960, 720).note).toMatch(/no 4:3.*centre-crops/);
    expect(veoAspect(720, 720).note).toMatch(/1:1/);
  });
  it("gap #13: a scope (2.39:1) film's clips are asked for at 16:9 (no note); a 2.39:1 size is still named", () => {
    expect(veoAspect(1280, 720)).toEqual({ aspectRatio: "16:9" });
    expect(veoAspect(1280, 536).note).toMatch(/no 2\.39:1.*centre-crops/);
  });
  it("env: same project and key as Gemini, VEO_LOCATION default us-central1; PREMIUM_HERO needs vertex", () => {
    const env = { GEMINI_BACKEND: "vertex", GOOGLE_CLOUD_PROJECT: "p", GOOGLE_CLOUD_LOCATION: "global", GOOGLE_APPLICATION_CREDENTIALS: "/k.json" };
    expect(veoVertexFromEnv(env)).toEqual({ project: "p", location: "us-central1", keyFile: "/k.json" });
    expect(veoVertexFromEnv({ ...env, VEO_LOCATION: "europe-west4" })!.location).toBe("europe-west4");
    expect(veoVertexFromEnv({})).toBeUndefined();
    expect(premiumHeroOn({ ...env, PREMIUM_HERO: "1" })).toBe(true);
    expect(premiumHeroOn({ PREMIUM_HERO: "1" })).toBe(false);
    expect(premiumHeroOn(env)).toBe(false);
  });
  it("PREMIUM_VIDEO=all|hero|off (default off); PREMIUM_HERO=1 is an alias for hero; needs the Vertex backend", () => {
    const v = { GEMINI_BACKEND: "vertex" };
    expect(premiumVideoMode(v)).toBe("off");
    expect(premiumVideoMode({ ...v, PREMIUM_VIDEO: "all" })).toBe("all");
    expect(premiumVideoMode({ ...v, PREMIUM_VIDEO: "HERO" })).toBe("hero");
    expect(premiumVideoMode({ ...v, PREMIUM_HERO: "1" })).toBe("hero");
    expect(premiumVideoMode({ ...v, PREMIUM_HERO: "1", PREMIUM_VIDEO: "all" })).toBe("all");
    expect(premiumVideoMode({ ...v, PREMIUM_HERO: "1", PREMIUM_VIDEO: "off" })).toBe("off");
    expect(premiumVideoMode({ PREMIUM_VIDEO: "all" })).toBe("off");
    expect(premiumHeroOn({ ...v, PREMIUM_VIDEO: "all" })).toBe(true);
  });
});

describe("VeoClient (fake Vertex)", () => {
  it("submits image-to-video with audio off, PAD, the duration and aspect; polls; charges once into the ledger", async () => {
    const { api, sent } = fakeApi([{ done: false }, done()]);
    const { b, lines } = budget();
    const c = new VeoClient({ api, budget: b });
    const name = await c.submit({ image: png, prompt: "Camera: slow push in.", negativePrompt: "eye contact with the camera", durationSec: 6, aspectRatio: "16:9", seed: 42 });
    expect(sent[0]).toMatchObject({ model: "veo-3.1-fast-generate-001", prompt: "Camera: slow push in.", image: { imageBytes: png.toString("base64"), mimeType: "image/png" },
      config: { numberOfVideos: 1, durationSeconds: 6, aspectRatio: "16:9", resolution: "720p", generateAudio: false, resizeMode: "PAD", negativePrompt: "eye contact with the camera", seed: 42 } });
    expect(await c.poll(name, 6)).toEqual({ state: "running" });
    const r = await c.poll(name, 6);
    expect(r).toMatchObject({ state: "succeeded", costUsd: 0.48 });
    expect(r.state === "succeeded" && r.video.toString()).toBe("clip");
    expect(lines).toEqual([{ item: "veo veo-3.1-fast-generate-001 6s 720p (op1)", costUsd: 0.48 }]);
  });
  it("pauses at the cap before submitting (spent + this clip > VERTEX_MAX_USD): nothing is sent", async () => {
    const { api, sent } = fakeApi([]);
    const c = new VeoClient({ api, budget: budget(29.8, 30).b });
    await expect(c.submit({ image: png, prompt: "x", durationSec: 6, aspectRatio: "16:9" })).rejects.toBeInstanceOf(VertexPausedError);
    expect(sent).toHaveLength(0);
  });
  it("a billing error pauses; 429 is a quota wait; 5xx is transient; a refusal is a failure; key redacted", async () => {
    const err = (status: number, message: string) => Object.assign(new Error(message), { status });
    const run = (e: Error) => new VeoClient({ api: fakeApi([], e).api, budget: budget().b, redact: ["SECRETKEY"] }).submit({ image: png, prompt: "x", durationSec: 4, aspectRatio: "16:9" });
    await expect(run(err(403, "BILLING_DISABLED for project"))).rejects.toMatchObject({ name: "VertexPausedError", reason: "billing" });
    await expect(run(err(429, "RESOURCE_EXHAUSTED"))).rejects.toBeInstanceOf(VeoQuotaError);
    await expect(run(err(503, "UNAVAILABLE"))).rejects.toMatchObject({ name: "VeoError", kind: "transient" });
    await expect(run(Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }))).rejects.toMatchObject({ kind: "network", code: "ENOTFOUND" });
    const bad = await run(err(400, "bad image key=SECRETKEY")).catch((e: VeoError) => e);
    expect(bad).toMatchObject({ kind: "failed" });
    expect((bad as Error).message).not.toContain("SECRETKEY");
  });
  it("an operation error or a safety-filtered clip is a failed state, never charged", async () => {
    const { b, lines } = budget();
    const c = new VeoClient({ api: fakeApi([{ done: true, error: { code: 3, message: "bad" } }, { done: true, response: { generatedVideos: [], raiMediaFilteredCount: 1, raiMediaFilteredReasons: ["celebrity"] } }]).api, budget: b });
    expect(await c.poll("op", 6)).toMatchObject({ state: "failed", error: expect.stringMatching(/operation failed/) });
    expect(await c.poll("op", 6)).toMatchObject({ state: "failed", error: expect.stringMatching(/safety check \(celebrity\)/) });
    expect(lines).toHaveLength(0);
  });
  it("ledger line: app vertex, counted by vertexSpentUsd (the same cap as Gemini)", () => {
    const f = join(mkdtempSync(join(tmpdir(), "veo-")), "ledger.jsonl");
    appendVeoSpend(f, { item: "veo veo-3.1-fast-generate-001 6s 720p (op1)", costUsd: 0.48 });
    const line = JSON.parse(readFileSync(f, "utf8").trim());
    expect(line).toMatchObject({ app: "vertex", item: "veo veo-3.1-fast-generate-001 6s 720p (op1)", jobUsd: 0.48, guardUsd: null });
    expect(vertexSpentUsd(f)).toBeCloseTo(0.48);
  });
});

describe("B5 hero tier (HERO_TIER, default fast)", () => {
  it("full Veo 3.1 prices (Vertex pricing page, 2026-11-23): $0.20/s video only at 720p and 1080p; a 6 s hero per tier", async () => {
    const { heroTier, heroTierModel, VEO_FULL_MODEL } = await import("./veo");
    expect(veoCostUsd(VEO_FULL_MODEL, 6, "720p", false)).toBeCloseTo(1.2);
    expect(veoCostUsd(VEO_FULL_MODEL, 6, "1080p", false)).toBeCloseTo(1.2);
    expect(veoCostUsd(VEO_FULL_MODEL, 6, "1080p", true)).toBeCloseTo(2.4);
    expect([heroTier({}), heroTier({ HERO_TIER: "full" }), heroTier({ HERO_TIER: "FULL1080" }), heroTier({ HERO_TIER: "4k" })]).toEqual(["fast", "full", "full1080", "fast"]);
    const base = { model: "veo-3.1-fast-generate-001", resolution: "720p" as const };
    expect(heroTierModel("fast", base)).toEqual(base);
    expect(heroTierModel("full1080", base)).toEqual({ model: VEO_FULL_MODEL, resolution: "1080p" });
  });
  it("a tiered submit uses the full model + resolution, checks the cap at the tier's price, and charges it", async () => {
    const { api, sent } = fakeApi([done()]);
    const { b, lines } = budget();
    const c = new VeoClient({ api, budget: b });
    const name = await c.submit({ image: png, prompt: "x", durationSec: 6, aspectRatio: "16:9", tier: "full1080" });
    expect(sent[0]).toMatchObject({ model: "veo-3.1-generate-001", config: { resolution: "1080p" } });
    expect(await c.poll(name, 6, "full1080")).toMatchObject({ state: "succeeded", costUsd: 1.2 });
    expect(lines).toEqual([{ item: "veo veo-3.1-generate-001 6s 1080p (op1)", costUsd: 1.2 }]);
    await expect(new VeoClient({ api, budget: budget(29, 30).b }).submit({ image: png, prompt: "x", durationSec: 6, aspectRatio: "16:9", tier: "full" })).rejects.toBeInstanceOf(VertexPausedError);
  });
});

describe("item 0: Veo availability probe + not-found classification (fakes only, no live call)", () => {
  const err = (status: number, message: string) => Object.assign(new Error(message), { status });
  const sub = { image: png, prompt: "x", durationSec: 4 as const, aspectRatio: "16:9" as const };
  beforeEach(() => resetVeoAvailability());

  it("classifies not found / retired / no access, and nothing else", () => {
    expect(isVeoModelUnavailable(404, "Publisher Model `projects/p/locations/us-central1/publishers/google/models/veo-3.1-fast-generate-001` not found.")).toBe(true);
    expect(isVeoModelUnavailable(0, "5 NOT_FOUND: model gone")).toBe(true);
    expect(isVeoModelUnavailable(400, "The model veo-3.1-generate-001 has been retired")).toBe(true);
    expect(isVeoModelUnavailable(400, "This model is no longer available")).toBe(true);
    expect(isVeoModelUnavailable(403, "PERMISSION_DENIED: the caller does not have access to publisher model veo")).toBe(true);
    expect(isVeoModelUnavailable(403, "BILLING_DISABLED for project")).toBe(false); // billing = a pause, not a fallback
    expect(isVeoModelUnavailable(400, "bad image")).toBe(false);
    expect(isVeoModelUnavailable(503, "UNAVAILABLE")).toBe(false);
    expect(isVeoModelUnavailable(429, "RESOURCE_EXHAUSTED")).toBe(false);
  });

  it("the probe is a metadata call, cached per process per model; a found model is submitted to", async () => {
    let probes = 0;
    const { api, sent } = fakeApi([]);
    api.getModel = async () => { probes++; return { name: "veo" }; };
    const c = new VeoClient({ api, budget: budget().b });
    expect(await c.checkAvailable()).toMatchObject({ model: "veo-3.1-fast-generate-001", state: "available" });
    await c.submit(sub);
    await new VeoClient({ api, budget: budget().b }).submit(sub); // another client in the same process: no new probe
    expect(probes).toBe(1);
    expect(sent).toHaveLength(2);
  });

  it("a probe that says not found: no generation is sent, the error is kind unavailable (the worker sends the shot to Wan)", async () => {
    const { api, sent } = fakeApi([]);
    api.getModel = async () => { throw err(404, "Publisher Model veo-3.1-fast-generate-001 not found. key=SECRETKEY"); };
    const e = await new VeoClient({ api, budget: budget().b, redact: ["SECRETKEY"] }).submit(sub).catch((x: VeoError) => x);
    expect(e).toMatchObject({ name: "VeoError", kind: "unavailable" });
    expect((e as Error).message).toMatch(/veo-3.1-fast-generate-001 unavailable/);
    expect((e as Error).message).not.toContain("SECRETKEY");
    expect(sent).toHaveLength(0);
    expect(cachedVeoAvailability("veo-3.1-fast-generate-001")).toMatchObject({ state: "unavailable" });
  });

  it("a probe outage is unknown (not cached): Veo is tried; an API without the metadata call is unknown too", async () => {
    const { api, sent } = fakeApi([]);
    api.getModel = async () => { throw err(503, "UNAVAILABLE"); };
    const c = new VeoClient({ api, budget: budget().b });
    expect(await c.checkAvailable()).toMatchObject({ state: "unknown" });
    expect(cachedVeoAvailability("veo-3.1-fast-generate-001")).toBeUndefined();
    await c.submit(sub);
    expect(sent).toHaveLength(1);
    expect(await new VeoClient({ api: fakeApi([]).api, budget: budget().b }).checkAvailable()).toMatchObject({ state: "unknown" });
  });

  it("a submit that comes back 404 is unavailable and marks the model, so the next shot skips it with no call", async () => {
    const { api, sent } = fakeApi([], err(404, "models/veo-3.1-fast-generate-001 is not found for API version v1"));
    const c = new VeoClient({ api, budget: budget().b });
    await expect(c.submit(sub)).rejects.toMatchObject({ kind: "unavailable", code: "404" });
    await expect(c.submit(sub)).rejects.toMatchObject({ kind: "unavailable" });
    expect(sent).toHaveLength(1);
  });

  it("per model: the hero tier's full model is probed on its own", async () => {
    const probed: string[] = [];
    const { api } = fakeApi([]);
    api.getModel = async (m) => { probed.push(m); if (m === "veo-3.1-generate-001") throw err(404, "not found"); return {}; };
    const c = new VeoClient({ api, budget: budget().b });
    await c.submit(sub);
    await expect(c.submit({ ...sub, tier: "full" })).rejects.toMatchObject({ kind: "unavailable" });
    expect(probed).toEqual(["veo-3.1-fast-generate-001", "veo-3.1-generate-001"]);
  });
});
