import { analyzeReferenceVideo, probe } from "@frameloop/providers";
import { refVideoDescribers, type LlmClient } from "@frameloop/llm";
import { REF_VIDEO_MAX_SEC, type ReferenceVideoAnalysis } from "@frameloop/shared";
import type { Prisma, PrismaClient } from "@frameloop/db";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface Store { get(key: string): Promise<Buffer>; put(key: string, body: Buffer, contentType: string): Promise<void> }

/** Stored on UserAsset.analysis: the analysis + where each shot's thumbnails live. */
export type StoredRefVideo = ReferenceVideoAnalysis & { thumbs: { index: number; first: string; middle: string; last: string }[] };

/** Duration check right after upload (ffprobe on a temp copy). */
export async function referenceVideoDuration(storage: Store, key: string): Promise<number> {
  const dir = await mkdtemp(join(tmpdir(), "refvid-"));
  try {
    const file = join(dir, "in");
    await writeFile(file, await storage.get(key));
    return (await probe(file)).durationSec;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Analyze a reference video (A2.5): local ffmpeg for shots, frames, motion and palette; flash-lite
 * for what each shot shows and the look. Thumbnails go to storage next to the video. Runs in the
 * background after upload; planning waits for it.
 */
export async function analyzeReferenceVideoAsset(deps: { prisma: PrismaClient; storage: Store; llm: LlmClient }, assetId: string): Promise<StoredRefVideo | null> {
  const a = await deps.prisma.userAsset.findUnique({ where: { id: assetId } });
  if (!a || a.kind !== "video") return null;
  await deps.prisma.userAsset.update({ where: { id: assetId }, data: { analysisStatus: "analyzing" } });
  const dir = await mkdtemp(join(tmpdir(), "refvid-"));
  try {
    const file = join(dir, "in");
    await writeFile(file, await deps.storage.get(a.storageKey));
    if ((await probe(file)).durationSec > REF_VIDEO_MAX_SEC + 1) throw new Error(`reference videos can be at most ${REF_VIDEO_MAX_SEC} s`);
    const { analysis, frames } = await analyzeReferenceVideo(file, refVideoDescribers(deps.llm));
    const thumbs = [];
    for (const f of frames) {
      const key = (part: string) => `${a.storageKey}.shots/${f.index}-${part}.jpg`;
      await Promise.all([deps.storage.put(key("first"), f.first, "image/jpeg"), deps.storage.put(key("middle"), f.middle, "image/jpeg"), deps.storage.put(key("last"), f.last, "image/jpeg")]);
      thumbs.push({ index: f.index, first: key("first"), middle: key("middle"), last: key("last") });
    }
    const stored: StoredRefVideo = { ...analysis, thumbs };
    await deps.prisma.userAsset.update({ where: { id: assetId }, data: { analysisStatus: "ready", analysis: stored as unknown as Prisma.InputJsonValue } });
    return stored;
  } catch (err) {
    await deps.prisma.userAsset.update({ where: { id: assetId }, data: { analysisStatus: "failed", description: `analysis failed: ${(err as Error).message.slice(0, 200)}` } });
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
