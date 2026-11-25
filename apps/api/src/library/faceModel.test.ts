import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BadRequestException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { faceModelShots } from "../quickstart/estimate";
import { faceModelStatus, trainFaceModel, type FaceModelDeps } from "./faceModel.service";

/** A fake fal: upload + queue submit + status/result. */
function fakeFetch(result: unknown = {}, status = "COMPLETED") {
  const urls: string[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    urls.push(`${init?.method ?? "GET"} ${url}`);
    if (url.includes("/storage/upload/initiate")) return new Response(JSON.stringify({ upload_url: "https://up/s", file_url: "https://v3.fal.media/files/z.zip" }), { status: 200 });
    if (init?.method === "PUT") return new Response("", { status: 200 });
    if (url.endsWith("/status")) return new Response(JSON.stringify({ status }), { status: 200 });
    if (init?.method === "POST") return new Response(JSON.stringify({ request_id: "req-1" }), { status: 200 });
    return new Response(JSON.stringify(result), { status: 200 });
  }) as unknown as typeof fetch;
  return { urls, fetchFn };
}

function deps(photoCount: number, over: Partial<FaceModelDeps> = {}, existing: Record<string, unknown> | null = null) {
  const extras = Array.from({ length: photoCount - 1 }, (_, i) => ({ assetId: `a${i + 2}`, angle: "front", expression: "neutral" }));
  const assets = Array.from({ length: photoCount }, (_, i) => ({ id: `a${i + 1}`, storageKey: `k${i + 1}`, mimeType: "image/jpeg" }));
  const created: unknown[] = [];
  const db = {
    libraryItem: { findFirst: vi.fn(async () => ({ id: "item1", userId: "u1", kind: "actor", handle: "maya", assetId: "a1", photos: extras })) },
    userAsset: { findMany: vi.fn(async () => assets), updateMany: vi.fn(async () => ({ count: 0 })) },
    faceModel: {
      findFirst: vi.fn(async (q: { where: { status?: string } }) => (q.where.status === "training" ? null : existing)),
      create: vi.fn(async (a: { data: Record<string, unknown> }) => { created.push(a.data); return { id: "fm1", error: null, createdAt: new Date(), updatedAt: new Date(), ...a.data }; }),
      update: vi.fn(async (a: { data: Record<string, unknown> }) => ({ ...existing, ...a.data })),
    },
  };
  const ledger = join(mkdtempSync(join(tmpdir(), "face-")), "ledger.jsonl");
  const f = fakeFetch();
  return { d: { db: db as never, storage: { get: vi.fn(async (k: string) => Buffer.from(k)) }, fal: { key: "k", fetchFn: f.fetchFn }, capUsd: 10, ledger, ...over } as FaceModelDeps, db, created, ledger, urls: f.urls };
}

describe("face model training (API)", () => {
  it("needs consent and the confirmed price", async () => {
    const { d } = deps(12);
    await expect(trainFaceModel(d, "u1", "item1", { confirmUsd: 2 })).rejects.toBeInstanceOf(BadRequestException);
    await expect(trainFaceModel(d, "u1", "item1", { consent: true, confirmUsd: 1.5 })).rejects.toThrow(/price is now \$2.00/);
  });
  it("too few photos: says how many more, with the photo guide; nothing is uploaded", async () => {
    const { d, urls } = deps(7);
    await expect(trainFaceModel(d, "u1", "item1", { consent: true, confirmUsd: 2 })).rejects.toThrow(/add 3 more photo\(s\).*front, both three-quarters/);
    expect(urls).toHaveLength(0);
  });
  it("starts the run: consent recorded on the photos, one fal ledger line, a training row linked by the main photo", async () => {
    const { d, db, created, ledger, urls } = deps(12);
    const v = await trainFaceModel(d, "u1", "item1", { consent: true, confirmUsd: 2 });
    expect(v).toMatchObject({ status: "training", photos: 12, costUsd: 2 });
    expect(db.userAsset.updateMany).toHaveBeenCalledWith({ where: { userId: "u1", id: { in: expect.any(Array) }, consentAt: null }, data: { consentAt: expect.any(Date) } });
    expect(created[0]).toMatchObject({ userId: "u1", libraryItemId: "item1", mainAssetKey: "k1", status: "training", providerJobId: "req-1@fal-ai/flux-lora-fast-training" });
    const lines = readFileSync(ledger, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { app: string; jobUsd: number; item: string });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ app: "fal", jobUsd: 2 });
    expect(urls.some((u) => u.startsWith("POST https://queue.fal.run/fal-ai/flux-lora-fast-training"))).toBe(true);
  });
  it("refuses past the fal cap (the ledger already holds earlier spend)", async () => {
    const { d } = deps(12, { capUsd: 1 });
    await expect(trainFaceModel(d, "u1", "item1", { consent: true, confirmUsd: 2 })).rejects.toThrow(/fal paused/);
  });
  it("status: a finished run becomes ready with its LoRA URL", async () => {
    const existing = { id: "fm1", status: "training", providerJobId: "req-1@fal-ai/flux-lora-fast-training", triggerWord: "fsqwert", photoAssetIds: ["a1"], costUsd: 2, error: null, createdAt: new Date(), updatedAt: new Date() };
    const f = fakeFetch({ diffusers_lora_file: { url: "https://v3.fal.media/files/lora.safetensors" } });
    const { d, db } = deps(12, { fal: { key: "k", fetchFn: f.fetchFn } }, existing);
    const v = await faceModelStatus(d, "u1", "item1");
    expect(v?.status).toBe("ready");
    expect(db.faceModel.update).toHaveBeenCalledWith({ where: { id: "fm1" }, data: { status: "ready", loraUrl: "https://v3.fal.media/files/lora.safetensors", error: null } });
  });
});

describe("estimate: keyframes linked to a ready face model", () => {
  const plan = {
    references: [{ assetId: "a1", assetKey: "k1", role: "character" as const, targetId: "c1" }, { assetId: "a9", assetKey: "k9", role: "character" as const, targetId: "c2" }],
    shots: [{ characterIds: ["c1"] }, { characterIds: ["c2"] }, { characterIds: ["c1", "c2"] }, { characterIds: [] }],
  } as never;
  const db = { faceModel: { findMany: vi.fn(async () => [{ mainAssetKey: "k1" }]) } };
  it("counts the shots with a linked person, only with FACE_MODEL=1", async () => {
    expect(await faceModelShots(db as never, plan, { FACE_MODEL: "1" })).toBe(2);
    expect(await faceModelShots(db as never, plan, {})).toBe(0);
  });
});
