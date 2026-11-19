import type { Job as BullJob } from "bullmq";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Deps } from "../deps";

const run = promisify(execFile);
const ffmpeg = (args: string[]) => run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { maxBuffer: 20 * 1024 * 1024 });

interface Probe {
  format?: { duration?: string; format_name?: string };
  streams?: { codec_type?: string; width?: number; height?: number }[];
}

/**
 * CMS media job (SPEC_ADDENDUM_2 §3.3): probe the upload (the real content, not
 * the claimed type), then make a poster frame; for video also a muted low-res
 * preview loop and a web-optimized MP4. processing -> ready | failed.
 */
export async function processMedia(deps: Deps, assetId: string): Promise<void> {
  const asset = await deps.prisma.mediaAsset.findUnique({ where: { id: assetId } });
  if (!asset || asset.status !== "processing") return;
  const dir = await mkdtemp(join(tmpdir(), "frameloop-media-"));
  const base = `cms/media/${asset.id}`;
  try {
    const input = join(dir, "original");
    await writeFile(input, await deps.storage.get(asset.storageKey));
    const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration,format_name:stream=codec_type,width,height", "-of", "json", input]);
    const probe = JSON.parse(stdout) as Probe;
    const v = probe.streams?.find((s) => s.codec_type === "video");
    if (!v?.width || !v.height) throw new Error("not a readable image or video");
    const duration = Number(probe.format?.duration ?? 0);
    const isVideo = asset.kind === "video";
    if (isVideo && !(duration > 0)) throw new Error("the video has no duration (corrupt or not a video)");
    if (!isVideo && duration > 1) throw new Error("uploaded as an image but the file is a video");

    const poster = join(dir, "poster.jpg");
    const at = isVideo ? Math.min(1, duration * 0.1).toFixed(2) : "0";
    await ffmpeg(["-ss", at, "-i", input, "-frames:v", "1", "-vf", "scale='min(1920,iw)':-2", "-q:v", "3", poster]);
    const update: { posterKey: string; previewKey?: string; optimizedKey?: string } = { posterKey: `${base}/poster.jpg` };
    await deps.storage.put(update.posterKey, await readFile(poster), "image/jpeg");

    if (isVideo) {
      const preview = join(dir, "preview.mp4");
      await ffmpeg(["-i", input, "-t", String(Math.min(6, duration)), "-an", "-vf", "scale=-2:360,fps=24,format=yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-movflags", "+faststart", preview]);
      const optimized = join(dir, "optimized.mp4");
      await ffmpeg(["-i", input, "-map", "0:v:0", "-map", "0:a:0?", "-vf", "scale='min(1920,iw)':-2,format=yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", optimized]);
      update.previewKey = `${base}/preview.mp4`;
      update.optimizedKey = `${base}/optimized.mp4`;
      await deps.storage.put(update.previewKey, await readFile(preview), "video/mp4");
      await deps.storage.put(update.optimizedKey, await readFile(optimized), "video/mp4");
    }

    await deps.prisma.mediaAsset.update({
      where: { id: asset.id },
      data: { ...update, status: "ready", width: v.width, height: v.height, durationSec: isVideo ? Math.round(duration * 100) / 100 : null, error: null },
    });
    deps.logger.info({ assetId, kind: asset.kind, width: v.width, height: v.height }, "media ready");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Retries come from BullMQ; on the last attempt the asset is marked failed with the reason. */
export async function handleMedia(deps: Deps, bull: BullJob<{ assetId: string }>): Promise<void> {
  try {
    await processMedia(deps, bull.data.assetId);
  } catch (err) {
    const last = bull.attemptsMade + 1 >= (bull.opts.attempts ?? 1);
    const message = (err as Error).message.slice(0, 500);
    if (last || /not a readable|no duration|is a video/.test(message)) {
      await deps.prisma.mediaAsset.update({ where: { id: bull.data.assetId }, data: { status: "failed", error: message } });
      deps.logger.warn({ assetId: bull.data.assetId, err: message }, "media processing failed");
      return;
    }
    throw err;
  }
}

/** On startup, re-queue uploads stuck in "processing" (e.g. the worker restarted mid-job). */
export async function requeueStuckMedia(deps: Deps, queue: { add: (n: string, d: unknown, o: { jobId: string }) => Promise<unknown> }): Promise<void> {
  const stuck = await deps.prisma.mediaAsset.findMany({ where: { status: "processing", createdAt: { lt: new Date(Date.now() - 10 * 60_000) } }, select: { id: true } });
  for (const a of stuck) await queue.add("media", { assetId: a.id }, { jobId: `media-${a.id}-requeue-${Date.now()}` });
}
