/**
 * Lip-sync stream (Shayan 2026-11-26): after a speaking shot's clip is made (and passed its checks), its mouth is
 * re-rendered to the slice of the user's own recording (params.speech). The unsynced clip is kept in storage and on the
 * job record; the synced clip becomes the shot's output; its cost is added to the job's. A failure of any kind (no
 * provider, the fal cap, a refusal, a vendor error) keeps the unsynced clip and records why: it never fails the shot.
 * Mouth-sync quality: NOT MEASURED (no cheap reliable check found; the record keeps vendor + lengths for review).
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { outputKey } from "@frameloop/db";
import { pickLipSync, type LipSyncVendor } from "@frameloop/shared";
import type { LipSyncInput, LipSyncProvider } from "@frameloop/providers";
import { voiceSlice } from "../assembly/lipSync";
import type { Deps } from "../deps";
import { probeVideo } from "../media/frames";

const run = promisify(execFile);

/** The two fal vendors (index.ts builds them when FAL_KEY is set). */
export interface LipSyncVendors {
  kling: LipSyncProvider & { usd(videoSec: number): number };
  sync: LipSyncProvider & { usd(videoSec: number): number };
}

export interface ShotSpeechParams { assetId: string; inSec: number; outSec: number; source?: string; tts?: boolean; voiceOver?: boolean }

export interface LipSyncRecord {
  synced: boolean;
  reason: string;
  vendor?: LipSyncVendor;
  costUsd?: number;
  /** the line's seconds (from the recording) and the clip's */
  lineSec?: number;
  clipSec?: number;
  scaledTo?: { width: number; height: number };
  /** where the unsynced clip is kept */
  unsyncedKey?: string;
  providerJobId?: string;
}

type StepDeps = Pick<Deps, "prisma" | "storage" | "logger"> & { lipSync?: LipSyncVendors };

/**
 * Sync one clip. `ledger` writes the fal spend line (the caller passes appendFalSpend). Returns the clip to keep,
 * the extra cost and the record (stored on job.request.lipSync by the caller).
 */
export async function lipSyncClip(deps: StepDeps, job: { id: string; projectId: string; nodeId: string; planKey?: string | null; params: unknown }, clip: Buffer, ledger?: (item: string, usd: number) => void): Promise<{ bytes: Buffer; costUsd: number; record?: LipSyncRecord }> {
  const speech = (job.params as { speech?: ShotSpeechParams } | null)?.speech;
  if (!speech) return { bytes: clip, costUsd: 0 };
  const keep = (reason: string, extra: Partial<LipSyncRecord> = {}) => ({ bytes: clip, costUsd: 0, record: { synced: false, reason, ...extra } });
  // GAPS_1126 #9: a line on a shot with no readable mouth (a wide, an insert) is heard over it, never lip-synced
  if (speech.voiceOver) return keep("a voice-over line (the shot shows no readable mouth): not lip-synced");
  if (!deps.lipSync) return keep("no lip-sync provider (FAL_KEY not set): the line plays as voice-over");
  const lineSec = speech.outSec - speech.inSec;
  if (!(lineSec > 0)) return keep("the shot's line has no length");
  try {
    // the recording must be the film owner's own upload (a plan edit cannot point at someone else's file)
    const [asset, project] = await Promise.all([
      deps.prisma.userAsset.findUnique({ where: { id: speech.assetId }, select: { userId: true, storageKey: true, status: true } }),
      deps.prisma.project.findUnique({ where: { id: job.projectId }, select: { userId: true } }),
    ]);
    if (!asset || !project || asset.userId !== project.userId) return keep("the recording is not this film owner's upload", { lineSec });
    const probe = await probeVideo(clip);
    const pick = pickLipSync({ width: probe.width, height: probe.height, seconds: probe.duration });
    const provider = deps.lipSync[pick.vendor];
    // the voice slice, padded with silence to the clip's length (both vendors then keep the whole clip: no cut-short shot)
    const slice = await voiceSlice(await deps.storage.get(asset.storageKey), speech.inSec, speech.outSec);
    const audio = await padAudio(slice, Math.max(probe.duration, lineSec));
    const video = pick.scaleTo ? await scaleClip(clip, pick.scaleTo) : clip;
    const input: LipSyncInput & { call: { videoSec: number; audioSec: number } } = { video, audio, mismatch: "cut_off", call: { videoSec: probe.duration, audioSec: Math.max(probe.duration, lineSec) } };
    const r = await provider.sync(input);
    const unsyncedKey = outputKey(job.projectId, job.nodeId, job.id, "mp4").replace(/\.mp4$/, ".unsynced.mp4");
    await deps.storage.put(unsyncedKey, clip, "video/mp4");
    const costUsd = r.costUsd ?? provider.usd(probe.duration);
    try { ledger?.(`lipsync ${pick.vendor} ${probe.duration.toFixed(1)}s clip, ${lineSec.toFixed(1)}s line, shot ${job.planKey ?? job.nodeId} (${job.id})`, costUsd); } catch (err) { deps.logger.warn({ err: (err as Error).message }, "lip-sync ledger line not written"); }
    return { bytes: r.video, costUsd, record: { synced: true, reason: pick.reason, vendor: pick.vendor, costUsd, lineSec, clipSec: probe.duration, ...(pick.scaleTo ? { scaledTo: pick.scaleTo } : {}), unsyncedKey, ...(r.providerJobId ? { providerJobId: r.providerJobId } : {}) } };
  } catch (err) {
    return keep(`lip sync failed (${(err as Error).message.slice(0, 200)}): the line plays as voice-over`, { lineSec });
  }
}

/** The audio padded with silence to `sec` (48 kHz mono WAV, what both vendors take). */
export async function padAudio(wav: Buffer, sec: number): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-pad-"));
  try {
    const src = join(dir, "in.wav"), out = join(dir, "out.wav");
    await writeFile(src, wav);
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", src, "-af", `apad=whole_dur=${sec.toFixed(3)}`, "-ac", "1", "-ar", "48000", "-c:a", "pcm_s16le", out]);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** The clip scaled to the size the vendor accepts ($0, ffmpeg; the audio stream is copied). */
export async function scaleClip(clip: Buffer, to: { width: number; height: number }): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-scale-"));
  try {
    const src = join(dir, "in.mp4"), out = join(dir, "out.mp4");
    await writeFile(src, clip);
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", src, "-vf", `scale=${to.width}:${to.height}:flags=lanczos`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p", "-c:a", "copy", out]);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
