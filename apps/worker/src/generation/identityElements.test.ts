import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeIdentityElement, KlingAdapter, type IdentityElementProvider } from "@frameloop/providers";
import { actorElementPhotos, elementCacheKey, elementForActor, fitElementVideo, identityElementsOn, klingElementsForShot, rankPeople } from "./identityElements";
import { frameRate } from "./videoEditStep";
import { probeVideo } from "../media/frames";

const OWNER = "u1";
const MODEL = "fal-ai/kling-video/v3/pro/image-to-video";
const consent = new Date("2026-11-20T10:00:00Z");

type Asset = { id: string; userId: string; storageKey: string; status: string; kind: string; consentAt: Date | null };
type Item = { id: string; userId: string; kind: string; handle: string; name: string; assetId: string; photos: unknown };

/** In-memory prisma (the few calls the module makes) + storage. */
function world(opts: { assets: Asset[]; items: Item[]; sheets: { id: string; planKey: string; description: string; referenceAssetKey?: string; kind?: string }[] }) {
  const files = new Map<string, Buffer>();
  for (const a of opts.assets) files.set(a.storageKey, Buffer.from(`photo:${a.id}`));
  const match = (a: Asset, w: { userId?: string; storageKey?: string; id?: string | { in: string[] } }) =>
    (!w.userId || a.userId === w.userId) && (!w.storageKey || a.storageKey === w.storageKey) && (!w.id || (typeof w.id === "string" ? a.id === w.id : w.id.in.includes(a.id)));
  const prisma = {
    project: { findUnique: vi.fn(async () => ({ userId: OWNER })) },
    userAsset: {
      findFirst: vi.fn(async ({ where }: { where: Parameters<typeof match>[1] }) => opts.assets.find((a) => match(a, where)) ?? null),
      findMany: vi.fn(async ({ where }: { where: Parameters<typeof match>[1] }) => opts.assets.filter((a) => match(a, where))),
    },
    libraryItem: { findFirst: vi.fn(async ({ where }: { where: { userId: string; kind: string; assetId: string } }) => opts.items.find((i) => i.userId === where.userId && i.kind === where.kind && i.assetId === where.assetId) ?? null) },
    edge: { findMany: vi.fn(async () => opts.sheets.map((s) => ({ from: { id: s.id, type: "character_sheet", planKey: s.planKey, params: { kind: s.kind ?? "person", description: `${s.description}: a person`, ...(s.referenceAssetKey ? { referenceAssetKey: s.referenceAssetKey } : {}) } } }))) },
  };
  const storage = {
    get: vi.fn(async (k: string) => { const b = files.get(k); if (!b) throw new Error(`no such key ${k}`); return b; }),
    put: vi.fn(async (k: string, b: Buffer) => { files.set(k, b); }),
  };
  const logger = { warn: vi.fn(), info: vi.fn() };
  return { deps: { prisma, storage, logger } as never, prisma, storage, files };
}

/** An actor with a main photo + extras; `consented` = how many of the photos (main first) have consent. */
function actor(id: string, n: number, consented = n) {
  const assets: Asset[] = Array.from({ length: n }, (_, i) => ({ id: `${id}-a${i}`, userId: OWNER, storageKey: `uploads/${id}-${i}.png`, status: "ready", kind: "image", consentAt: i < consented ? consent : null }));
  const angles = ["profile_left", "three_quarter_left", "front", "three_quarter_right", "profile_right"];
  const item: Item = { id, userId: OWNER, kind: "actor", handle: id, name: id[0]!.toUpperCase() + id.slice(1), assetId: assets[0]!.id, photos: assets.slice(1).map((a, i) => ({ assetId: a.id, angle: angles[i % angles.length], expression: "neutral" })) };
  return { assets, item, key: assets[0]!.storageKey };
}

const parents = [{ id: "kf1", type: "shot_keyframe" }];
const spec = (action: string, wardrobe: string[] = []) => ({ actionStart: "", action, wardrobe: wardrobe.map((characterId) => ({ characterId, name: characterId, outfit: "", look: "" })) }) as never;

beforeEach(() => {
  process.env.SPEND_LEDGER_FILE = join(mkdtempSync(join(tmpdir(), "fl-elements-")), "ledger.jsonl");
});

describe("Kling Elements from Library actors (gap #14)", () => {
  it("on only with FAL_KEY, off with KLING_ELEMENTS=0", () => {
    expect(identityElementsOn({})).toBe(false);
    expect(identityElementsOn({ FAL_KEY: "k" })).toBe(true);
    expect(identityElementsOn({ FAL_KEY: "k", KLING_ELEMENTS: "0" })).toBe(false);
  });

  it("consent is required: a main photo without consent = no element; extras without consent are left out", async () => {
    const noMain = actor("mira", 4, 0);
    const w1 = world({ assets: noMain.assets, items: [noMain.item], sheets: [] });
    expect(await actorElementPhotos(w1.deps, OWNER, noMain.key)).toMatch(/no recorded consent/);
    const two = actor("joe", 5, 2); // main + 1 consented extra
    const w2 = world({ assets: two.assets, items: [two.item], sheets: [] });
    const r = await actorElementPhotos(w2.deps, OWNER, two.key);
    expect(typeof r === "string" ? r : r.photos.map((p) => p.assetId)).toEqual(["joe-a0", "joe-a1"]);
    const one = actor("ana", 3, 1);
    const w3 = world({ assets: one.assets, items: [one.item], sheets: [] });
    expect(await actorElementPhotos(w3.deps, OWNER, one.key)).toMatch(/needs 2 consented photos/);
    // not a Library actor (a plain upload) / someone else's photo
    const w4 = world({ assets: [{ ...two.assets[0]!, userId: "other" }], items: [], sheets: [] });
    expect(await actorElementPhotos(w4.deps, OWNER, two.key)).toMatch(/not this film owner's upload/);
  });

  it("a frontal + up to 3 references, other angles before extra front photos", async () => {
    const a = actor("mira", 6);
    const w = world({ assets: a.assets, items: [a.item], sheets: [] });
    const r = await actorElementPhotos(w.deps, OWNER, a.key);
    if (typeof r === "string") throw new Error(r);
    // extras: a1 profile_left, a2 three_quarter_left, a3 front, a4 three_quarter_right, a5 profile_right
    expect(r.photos.map((p) => p.assetId)).toEqual(["mira-a0", "mira-a2", "mira-a4", "mira-a1"]);
  });

  it("creates the element once and reuses it across films; a new photo set or an old cache makes it again", async () => {
    const a = actor("mira", 3);
    const w = world({ assets: a.assets, items: [a.item], sheets: [] });
    const provider = new FakeIdentityElement();
    const photos = await actorElementPhotos(w.deps, OWNER, a.key);
    if (typeof photos === "string") throw new Error(photos);
    const t0 = Date.parse("2026-11-26T10:00:00Z");
    const first = await elementForActor(w.deps, provider, { ownerId: OWNER, model: MODEL, actor: photos, ttlMs: 24 * 3_600_000, now: t0 });
    expect(first.cached).toBe(false);
    expect(provider.calls).toEqual([{ name: "Mira", images: 3 }]);
    const cached = JSON.parse(w.files.get(elementCacheKey(OWNER, "mira", MODEL))!.toString());
    expect(cached).toMatchObject({ provider: "fake:identity-element", model: MODEL, photoAssetIds: ["mira-a0", "mira-a2", "mira-a1"], consentAt: [consent.toISOString(), consent.toISOString(), consent.toISOString()] });
    // the next film (same actor, same model): no new create
    const again = await elementForActor(w.deps, provider, { ownerId: OWNER, model: MODEL, actor: photos, ttlMs: 24 * 3_600_000, now: t0 + 3_600_000 });
    expect(again.cached).toBe(true);
    expect(provider.calls).toHaveLength(1);
    // another model: its own element
    await elementForActor(w.deps, provider, { ownerId: OWNER, model: "fal-ai/kling-video/v3/standard/image-to-video", actor: photos, ttlMs: 24 * 3_600_000, now: t0 });
    expect(provider.calls).toHaveLength(2);
    // a photo removed (or its consent withdrawn): made again
    await elementForActor(w.deps, provider, { ownerId: OWNER, model: MODEL, actor: { ...photos, photos: photos.photos.slice(0, 2) }, ttlMs: 24 * 3_600_000, now: t0 });
    expect(provider.calls).toHaveLength(3);
    // older than the TTL (fal storage links may expire): made again
    await elementForActor(w.deps, provider, { ownerId: OWNER, model: MODEL, actor: { ...photos, photos: photos.photos.slice(0, 2) }, ttlMs: 24 * 3_600_000, now: t0 + 25 * 3_600_000 });
    expect(provider.calls).toHaveLength(4);
    // each create = one $0 fal ledger line
    const lines = readFileSync(process.env.SPEND_LEDGER_FILE!, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { app: string; item: string });
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatchObject({ app: "fal" });
    expect(lines[0]!.item).toMatch(/kling element @mira \(3 consented photos/);
  });

  it("main people first, at most 3 elements; people past the cap are not uploaded", async () => {
    const actors = ["mira", "joe", "ana", "kai"].map((id) => actor(id, 3));
    const w = world({
      assets: actors.flatMap((a) => a.assets), items: actors.map((a) => a.item),
      sheets: actors.map((a, i) => ({ id: `cs${i}`, planKey: `c${i}`, description: a.item.name, referenceAssetKey: a.key })),
    });
    const provider = new FakeIdentityElement();
    // Kai is named first in the action, Ana is first in the wardrobe order
    const r = await klingElementsForShot(w.deps, provider, { projectId: "p1", parents, spec: spec("Kai hands Mira the map", ["c2"]), model: MODEL, env: { FAL_KEY: "k" } });
    expect(r.record.path).toBe("kling_elements");
    expect(r.elements.map((e) => e.name)).toEqual(["Kai", "Mira", "Ana"]);
    expect(r.record.notUsed).toEqual([{ name: "Joe", reason: "over 3 elements per request" }]);
    expect(provider.calls.map((c) => c.name)).toEqual(["Kai", "Mira", "Ana"]);
    expect(JSON.stringify(r.record)).not.toContain("https://");
  });

  it("rankPeople: action order, then wardrobe order, then as found", () => {
    const people = [{ name: "A", characterId: "c1" }, { name: "B", characterId: "c2" }, { name: "C", characterId: "c3" }];
    expect(rankPeople(people, spec("C waves", ["c2"])).map((p) => p.name)).toEqual(["C", "B", "A"]);
    expect(rankPeople(people).map((p) => p.name)).toEqual(["A", "B", "C"]);
  });

  it("no actor / too few consented photos: today's request, with the reason (never refuses)", async () => {
    const few = actor("mira", 2, 1);
    const w = world({ assets: few.assets, items: [few.item], sheets: [{ id: "cs0", planKey: "c0", description: "Mira", referenceAssetKey: few.key }, { id: "cs1", planKey: "c1", description: "Stranger" }] });
    const r = await klingElementsForShot(w.deps, new FakeIdentityElement(), { projectId: "p1", parents, model: MODEL, env: { FAL_KEY: "k" } });
    expect(r.elements).toEqual([]);
    expect(r.record.path).toBe("references_only");
    expect(r.record.note).toMatch(/today's request/);
    expect(r.record.notUsed.map((x) => x.reason)).toEqual([expect.stringMatching(/needs 2 consented photos/), "no reference photo (planned character)"]);
  });

  it("a provider error is recorded and the shot goes on without the element", async () => {
    const a = actor("mira", 3);
    const w = world({ assets: a.assets, items: [a.item], sheets: [{ id: "cs0", planKey: "c0", description: "Mira", referenceAssetKey: a.key }] });
    const failing: IdentityElementProvider = { id: "fail", limits: { minImages: 2, maxImages: 4, maxPerRequest: 3 }, create: async () => { throw new Error("fal upload 503"); } };
    const r = await klingElementsForShot(w.deps, failing, { projectId: "p1", parents, model: MODEL, env: { FAL_KEY: "k" } });
    expect(r.record).toMatchObject({ path: "references_only", notUsed: [{ name: "Mira", reason: "element not made: fal upload 503" }] });
    expect(existsSync(process.env.SPEND_LEDGER_FILE!)).toBe(false);
  });

  it("end to end with a fake fal: the elements reach the Kling request body", async () => {
    const a = actor("mira", 3);
    const w = world({ assets: a.assets, items: [a.item], sheets: [{ id: "cs0", planKey: "c0", description: "Mira", referenceAssetKey: a.key }] });
    const r = await klingElementsForShot(w.deps, new FakeIdentityElement(), { projectId: "p1", parents, model: MODEL, env: { FAL_KEY: "k" } });
    const sent: Record<string, unknown>[] = [];
    const fetchFn = (async (_url: string, init?: RequestInit) => { sent.push(JSON.parse(String(init?.body))); return new Response(JSON.stringify({ request_id: "req-1" }), { status: 200 }); }) as unknown as typeof fetch;
    const kling = new KlingAdapter(MODEL, { key: "test", fetchFn });
    await kling.submit({ nodeType: "shot_video", prompt: "Mira opens the door", seed: 1, width: 1280, height: 720, durationSec: 5, refImages: [Buffer.from("kf")], params: { klingElements: r.elements } });
    expect(sent[0]!.elements).toEqual([{ frontal_image_url: "https://fake.fal/mira/front.png", reference_image_urls: ["https://fake.fal/mira/ref-1.png", "https://fake.fal/mira/ref-2.png"] }]);
    expect(String(sent[0]!.prompt)).toMatch(/^@Element1 is Mira\. Mira opens the door/);
  });
});

describe("Leftovers L2: an actor's short consented video as the Kling video element", () => {
  /** an actor with photos + a video entry in LibraryItem.photos (kind "video"); `videoConsent` false = no consent on it */
  function withVideo(id: string, photos: number, videoConsent = true) {
    const a = actor(id, photos);
    const v: Asset = { id: `${id}-v`, userId: OWNER, storageKey: `uploads/${id}-v.mp4`, status: "ready", kind: "video", consentAt: videoConsent ? consent : null };
    a.item.photos = [...(a.item.photos as unknown[]), { kind: "video", assetId: v.id, durationSec: 5, singlePerson: true }];
    return { ...a, assets: [...a.assets, v], video: v };
  }
  const fit = vi.fn(async (b: Buffer) => Buffer.concat([Buffer.from("fitted:"), b]));

  it("actorElementPhotos: the video is listed only with consent recorded on it; photo readers never see it as a photo", async () => {
    const a = withVideo("mira", 1);
    const w = world({ assets: a.assets, items: [a.item], sheets: [] });
    const r = await actorElementPhotos(w.deps, OWNER, a.key);
    if (typeof r === "string") throw new Error(r);
    expect(r.photos.map((p) => p.assetId)).toEqual(["mira-a0"]); // one photo is enough when a video is there
    expect(r.video).toMatchObject({ assetId: "mira-v", storageKey: "uploads/mira-v.mp4" });
    const b = withVideo("joe", 1, false);
    const w2 = world({ assets: b.assets, items: [b.item], sheets: [] });
    expect(await actorElementPhotos(w2.deps, OWNER, b.key)).toMatch(/needs 2 consented photos/);
  });

  it("the shot's first person with a video gets the video element ({ video_url }); the next one falls back to photos; cached apart", async () => {
    const m = withVideo("mira", 3), j = withVideo("joe", 3), k = withVideo("kai", 1);
    const w = world({
      assets: [...m.assets, ...j.assets, ...k.assets], items: [m.item, j.item, k.item],
      sheets: [{ id: "cs0", planKey: "c0", description: "Mira", referenceAssetKey: m.key }, { id: "cs1", planKey: "c1", description: "Joe", referenceAssetKey: j.key }, { id: "cs2", planKey: "c2", description: "Kai", referenceAssetKey: k.key }],
    });
    const provider = new FakeIdentityElement();
    const r = await klingElementsForShot(w.deps, provider, { projectId: "p1", parents, model: MODEL, env: { FAL_KEY: "k" }, fitVideo: fit });
    expect(r.elements.map((e) => [e.name, e.request])).toEqual([
      ["Mira", { video_url: "https://fake.fal/mira/element.mp4" }],
      ["Joe", { frontal_image_url: "https://fake.fal/joe/front.png", reference_image_urls: ["https://fake.fal/joe/ref-1.png", "https://fake.fal/joe/ref-2.png"] }],
    ]);
    // Kai has a video but the request's one video element is taken, and only 1 photo
    expect(r.record.notUsed).toEqual([{ name: "Kai", reason: expect.stringMatching(/one video element is taken and only 1 consented photo/) }]);
    expect(r.record.elements.map((e) => [e.name, !!e.video, e.photoAssetIds])).toEqual([["Mira", true, ["video:mira-v"]], ["Joe", false, ["joe-a0", "joe-a2", "joe-a1"]]]);
    expect(fit).toHaveBeenCalledTimes(1);
    expect(provider.calls).toEqual([{ name: "Mira", images: 0, video: true }, { name: "Joe", images: 3 }]);
    // the video element has its own cache entry next to the photo element
    expect(w.files.has(elementCacheKey(OWNER, "mira", MODEL, true))).toBe(true);
    expect(w.files.has(elementCacheKey(OWNER, "mira", MODEL))).toBe(false);
    const again = await klingElementsForShot(w.deps, provider, { projectId: "p1", parents, model: MODEL, env: { FAL_KEY: "k" }, fitVideo: fit });
    expect(again.record.elements.every((e) => e.cached)).toBe(true);
    expect(fit).toHaveBeenCalledTimes(1);
    const lines = readFileSync(process.env.SPEND_LEDGER_FILE!, "utf8");
    expect(lines).toMatch(/kling element @mira \(1 consented video uploaded/);
  });

  it("a provider that takes no video (no limits.videoSec): photos only", async () => {
    const m = withVideo("mira", 3);
    const w = world({ assets: m.assets, items: [m.item], sheets: [{ id: "cs0", planKey: "c0", description: "Mira", referenceAssetKey: m.key }] });
    const fake = new FakeIdentityElement();
    const noVideo: IdentityElementProvider = { id: fake.id, limits: { minImages: 2, maxImages: 4, maxPerRequest: 3 }, create: (i) => fake.create(i) };
    const r = await klingElementsForShot(w.deps, noVideo, { projectId: "p1", parents, model: MODEL, env: { FAL_KEY: "k" }, fitVideo: fit });
    expect(r.elements[0]!.request).toHaveProperty("frontal_image_url");
  });

  it("fake-fal e2e: the video element reaches the Kling body as fal documents it", async () => {
    const m = withVideo("mira", 1);
    const w = world({ assets: m.assets, items: [m.item], sheets: [{ id: "cs0", planKey: "c0", description: "Mira", referenceAssetKey: m.key }] });
    const r = await klingElementsForShot(w.deps, new FakeIdentityElement(), { projectId: "p1", parents, model: MODEL, env: { FAL_KEY: "k" }, fitVideo: fit });
    const sent: Record<string, unknown>[] = [];
    const fetchFn = (async (_url: string, init?: RequestInit) => { sent.push(JSON.parse(String(init?.body))); return new Response(JSON.stringify({ request_id: "req-1" }), { status: 200 }); }) as unknown as typeof fetch;
    await new KlingAdapter(MODEL, { key: "test", fetchFn }).submit({ nodeType: "shot_video", prompt: "Mira waves", seed: 1, width: 1280, height: 720, durationSec: 5, refImages: [Buffer.from("kf")], params: { klingElements: r.elements } });
    expect(sent[0]!.elements).toEqual([{ video_url: "https://fake.fal/mira/element.mp4" }]);
    expect(String(sent[0]!.prompt)).toMatch(/^@Element1 is Mira\./);
  });
});

describe("Leftovers L2: fitElementVideo (real ffmpeg)", () => {
  it("a small 15 fps phone clip is fitted to fal's video element window: short side 720, 24 fps, no sound, length kept", async () => {
    const { execFileSync } = await import("node:child_process");
    const src = execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=480x270:r=15:d=4", "-f", "lavfi", "-i", "sine=d=4", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-f", "mp4", "-movflags", "frag_keyframe+empty_moov", "pipe:1"], { maxBuffer: 1 << 26 });
    const out = await fitElementVideo(src);
    const p = await probeVideo(out);
    expect(Math.min(p.width, p.height)).toBeGreaterThanOrEqual(720);
    expect(p.audio).toBe(false);
    expect(p.duration).toBeGreaterThan(3.8);
    expect(await frameRate(out)).toBeCloseTo(24, 1);
  }, 60_000);
});
