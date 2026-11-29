import { describe, expect, it, vi } from "vitest";
import { BadRequestException } from "@nestjs/common";
import { LibraryController } from "./library.controller";
import { ActorPhotosSchema } from "@frameloop/shared";
import { attachReferences, brandKit, mentionRefs } from "../quickstart/chat.service";

function fakePrisma(asset: Record<string, unknown> | null) {
  return {
    db: {
      userAsset: { findFirst: vi.fn(async () => asset), update: vi.fn(async () => ({})), updateMany: vi.fn(), findMany: vi.fn(async () => []) },
      libraryItem: { findUnique: vi.fn(async () => null), create: vi.fn(async (a: { data: unknown }) => a.data), findMany: vi.fn(async () => []) },
    },
  };
}
const body = { kind: "actor", handle: "Maya", name: "Maya", assetId: "a1" };

describe("library: consent for real people", () => {
  it("an actor without consent is refused", async () => {
    const c = new LibraryController(fakePrisma({ id: "a1", hasFace: true, consentAt: null, description: "" }) as never, {} as never);
    await expect(c.create("u1", body)).rejects.toBeInstanceOf(BadRequestException);
  });
  it("consent given now is recorded on the photo, and the handle is normalised", async () => {
    const p = fakePrisma({ id: "a1", hasFace: true, consentAt: null, description: "" });
    const item = await new LibraryController(p as never, {} as never).create("u1", { ...body, consent: true });
    expect(p.db.userAsset.update).toHaveBeenCalledWith({ where: { id: "a1" }, data: { consentAt: expect.any(Date) } });
    expect(item).toMatchObject({ handle: "maya", kind: "actor", userId: "u1" });
  });
  it("a product photo without a face needs no consent; its label text is kept", async () => {
    const p = fakePrisma({ id: "a1", hasFace: false, consentAt: null, description: "a can" });
    const item = await new LibraryController(p as never, {} as never).create("u1", { kind: "product", handle: "northfield", name: "Northfield can", assetId: "a1", labelText: "NORTHFIELD" });
    expect(p.db.userAsset.update).not.toHaveBeenCalled();
    expect(item).toMatchObject({ labelText: "NORTHFIELD", description: "a can" });
  });
});

describe("@mentions bind by name", () => {
  const plan = { locations: [{ id: "l1" }], characters: [{ id: "c1", name: "The Barista" }, { id: "c2", name: "Maya" }], subjects: [{ id: "s1", name: "Northfield can" }] } as never;
  it("the actor binds to the character with its name, the product to its subject, with its label", () => {
    const refs = mentionRefs([
      { handle: "maya", kind: "actor", name: "Maya", description: "", assetId: "a1", assetKey: "k1" },
      { handle: "northfield", kind: "product", name: "Northfield can", description: "", labelText: "NORTHFIELD", assetId: "a2", assetKey: "k2" },
    ]);
    const r = (attachReferences(plan, refs) as unknown as { references: { targetId?: string; labelText?: string; role: string }[] }).references;
    expect(r.find((x) => x.role === "character")!.targetId).toBe("c2");
    expect(r.find((x) => x.role === "subject")).toMatchObject({ targetId: "s1", labelText: "NORTHFIELD" });
  });
});

describe("E5 brand kit", () => {
  const items = [
    { handle: "northfield", kind: "product" as const, name: "Northfield can", description: "", assetId: "a2", assetKey: "k2" },
    { handle: "nf-logo", kind: "logo" as const, name: "Northfield logo", description: "", assetId: "a3", assetKey: "k3" },
  ];
  it("product photo + logo + the plan's CTA; a logo is never a planner reference", () => {
    expect(brandKit(items, " Try it today ")).toEqual({ productKey: "k2", productName: "Northfield can", logoKey: "k3", cta: "Try it today" });
    expect(mentionRefs(items).map((r) => r.role)).toEqual(["subject"]);
    expect(brandKit([], "x")).toBeUndefined();
  });
});

describe("Leftovers L2 (gap #14): an actor's short video for the Kling video element", () => {
  const { execFileSync } = require("node:child_process") as typeof import("node:child_process");
  const clip = (sec: number) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `testsrc2=s=320x240:r=24:d=${sec}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-f", "mp4", "-movflags", "frag_keyframe+empty_moov", "pipe:1"], { maxBuffer: 1 << 24 });
  const photos = [{ assetId: "p2", angle: "profile_left", expression: "neutral" }];
  function setup(over: { consentAt?: Date | null; sec?: number; stored?: unknown[] } = {}) {
    const video = { id: "v1", userId: "u1", storageKey: "users/u1/v1.mp4", status: "ready", kind: "video", consentAt: over.consentAt === undefined ? new Date() : over.consentAt };
    const item = { id: "i1", userId: "u1", kind: "actor", handle: "maya", name: "Maya", assetId: "p1", photos: over.stored ?? photos };
    const update = vi.fn(async (a: { data: { photos: unknown } }) => ({ ...item, photos: a.data.photos }));
    const prisma = { db: {
      userAsset: { findFirst: vi.fn(async () => video), update: vi.fn(async () => ({})) },
      libraryItem: { findFirst: vi.fn(async () => item), update },
    } };
    const bytes = clip(over.sec ?? 5);
    const storage = { storage: { get: vi.fn(async () => bytes) } };
    return { c: new LibraryController(prisma as never, storage as never), update, prisma };
  }
  it("a 3-8 s consented video of only this person is stored next to the photos (one per actor), the photos kept", async () => {
    const s = setup();
    const r = await s.c.addVideo("u1", "i1", { assetId: "v1", singlePerson: true });
    expect(r.photos).toEqual([...photos, { kind: "video", assetId: "v1", durationSec: expect.closeTo(5, 1), singlePerson: true }]);
    expect(ActorPhotosSchema.safeParse(r.photos).data).toEqual(photos); // photo readers never see the video
  });
  it("refused: not 3-8 s, no consent (unless given now), not confirmed single-person", async () => {
    await expect(setup({ sec: 12 }).c.addVideo("u1", "i1", { assetId: "v1", singlePerson: true })).rejects.toThrow(/3-8 s/);
    await expect(setup({ consentAt: null }).c.addVideo("u1", "i1", { assetId: "v1", singlePerson: true })).rejects.toThrow(/confirm it is you/);
    const now = setup({ consentAt: null });
    await now.c.addVideo("u1", "i1", { assetId: "v1", singlePerson: true, consent: true });
    expect(now.prisma.db.userAsset.update).toHaveBeenCalledWith({ where: { id: "v1" }, data: { consentAt: expect.any(Date) } });
    await expect(setup().c.addVideo("u1", "i1", { assetId: "v1" })).rejects.toBeInstanceOf(BadRequestException);
  });
  it("adding or removing a photo keeps the video; DELETE /video removes only the video", async () => {
    const stored = [...photos, { kind: "video", assetId: "v1", durationSec: 5, singlePerson: true }];
    const s = setup({ stored });
    const removed = await s.c.removePhoto("u1", "i1", "p2");
    expect(removed.photos).toEqual([{ kind: "video", assetId: "v1", durationSec: 5, singlePerson: true }]);
    const noVideo = await setup({ stored }).c.removeVideo("u1", "i1");
    expect(noVideo.photos).toEqual(photos);
  });
  it("the list says how the actor is used as a Kling element: consented ready photos (max 4) and the video", async () => {
    const item = { id: "i1", userId: "u1", kind: "actor", handle: "maya", name: "Maya", assetId: "p1", photos: [...photos, { assetId: "p3", angle: "front", expression: "neutral" }, { kind: "video", assetId: "v1", durationSec: 5, singlePerson: true }] };
    const assets = [
      { id: "p1", storageKey: "k1", status: "ready", kind: "image", consentAt: new Date(), hasFace: true },
      { id: "p2", storageKey: "k2", status: "ready", kind: "image", consentAt: new Date(), hasFace: true },
      { id: "p3", storageKey: "k3", status: "ready", kind: "image", consentAt: null, hasFace: true },
      { id: "v1", storageKey: "kv", status: "ready", kind: "video", consentAt: new Date(), hasFace: false },
    ];
    const prisma = { db: { libraryItem: { findMany: vi.fn(async () => [item]) }, userAsset: { findMany: vi.fn(async () => assets) } } };
    const [r] = await new LibraryController(prisma as never, { storage: { presignedUrl: async (k: string) => `https://s/${k}` } } as never).list("u1");
    expect(r).toMatchObject({ klingElement: { photos: 2, minPhotos: 2, video: true, ready: true }, video: { assetId: "v1", durationSec: 5, consent: true, url: "https://s/kv" } });
    expect(r!.photos.map((p: { assetId: string }) => p.assetId)).toEqual(["p2", "p3"]);
  });
});

describe("several actor photos at once: one consent per actor, tags optional", () => {
  function setup(mainConsent: Date | null) {
    const item = { id: "i1", userId: "u1", kind: "actor", handle: "maya", name: "Maya", assetId: "p1", photos: [] };
    const assets: Record<string, { id: string; hasFace: boolean; consentAt: Date | null }> = { p1: { id: "p1", hasFace: true, consentAt: mainConsent }, p2: { id: "p2", hasFace: true, consentAt: null } };
    const update = vi.fn(async (a: { data: { photos: unknown } }) => ({ ...item, photos: a.data.photos }));
    const prisma = { db: {
      userAsset: { findFirst: vi.fn(async (a: { where: { id: string } }) => assets[a.where.id] ?? null), update: vi.fn(async () => ({})) },
      libraryItem: { findFirst: vi.fn(async () => item), update },
    } };
    return { c: new LibraryController(prisma as never, {} as never), prisma };
  }
  it("a photo added to a consented actor needs no new tick (recorded on the photo); untagged = front, neutral", async () => {
    const s = setup(new Date());
    const r = await s.c.addPhoto("u1", "i1", { assetId: "p2" });
    expect(r.photos).toEqual([{ assetId: "p2", angle: "front", expression: "neutral" }]);
    expect(s.prisma.db.userAsset.update).toHaveBeenCalledWith({ where: { id: "p2" }, data: { consentAt: expect.any(Date) } });
  });
  it("an actor without consent still needs it (given now, or refused)", async () => {
    await expect(setup(null).c.addPhoto("u1", "i1", { assetId: "p2" })).rejects.toThrow(/confirm it is you/);
    const now = setup(null);
    await now.c.addPhoto("u1", "i1", { assetId: "p2", angle: "profile_left", consent: true });
    expect(now.prisma.db.userAsset.update).toHaveBeenCalledWith({ where: { id: "p2" }, data: { consentAt: expect.any(Date) } });
  });
});
