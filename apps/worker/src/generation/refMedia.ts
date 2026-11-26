/**
 * GAPS_1126 #1: the user's own uploads reach fal at JOB time (never at plan time). A shot_video node on Seedance
 * reference-to-video carries params.refMedia (set by the API from the plan: the motion / structure reference's segment
 * for this shot, a speaking shot's slice of the user's recording). Here each file is
 * - checked: the film owner's own upload; a video only with consent (hasFace false, or consentAt set: a video's face
 *   check may be unknown, so unknown counts as "may show a face");
 * - cut and fitted to fal's limits ($0, ffmpeg): video MP4 H.264, no sound, inside ~480p..~720p, combined 2-15 s, < 50 MB;
 *   audio WAV mono, combined <= 15 s, <= 15 MB;
 * - uploaded to fal storage; the links go only on GenInput.params (not hashed) and into the fal request.
 * The job record names the files by asset id + seconds, never the links. A file not sent is recorded with why.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { REF_MEDIA_LIMITS, refVideoSize, type RefMedia } from "@frameloop/shared";
import type { Deps } from "../deps";
import { voiceSlice } from "../assembly/lipSync";
import { probeVideo } from "../media/frames";

const run = promisify(execFile);
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_AUDIO_BYTES = 15 * 1024 * 1024;

export type Uploader = (bytes: Buffer, contentType: string, fileName: string) => Promise<string>;

export type RefMediaRecord = {
  videos: { assetId: string; inSec: number; outSec: number; sec: number; width: number; height: number }[];
  audios: { assetId: string; inSec: number; outSec: number; sec: number }[];
  notSent: { assetId: string; kind: "video" | "audio"; reason: string }[];
};

export interface RefMediaParams { refVideoUrls: string[]; refAudioUrls: string[]; refVideoSec: number }

/** Cut + fit + upload this shot's reference files. Throws only on an upload error (the job retries like any fal error). */
export async function uploadRefMedia(deps: Pick<Deps, "prisma" | "storage">, job: { projectId: string; params: unknown }, upload: Uploader): Promise<{ params: RefMediaParams; record: RefMediaRecord } | undefined> {
  const refMedia = (job.params as { refMedia?: RefMedia } | null)?.refMedia;
  if (!refMedia?.videos?.length && !refMedia?.audios?.length) return undefined;
  const owner = (await deps.prisma.project.findUnique({ where: { id: job.projectId }, select: { userId: true } }))?.userId;
  const record: RefMediaRecord = { videos: [], audios: [], notSent: [] };
  const params: RefMediaParams = { refVideoUrls: [], refAudioUrls: [], refVideoSec: 0 };
  const assetOf = (id: string) => deps.prisma.userAsset.findUnique({ where: { id }, select: { userId: true, storageKey: true, status: true, hasFace: true, consentAt: true } });

  let videoLeft: number = REF_MEDIA_LIMITS.maxSec;
  for (const v of (refMedia.videos ?? []).slice(0, REF_MEDIA_LIMITS.videos)) {
    const skip = (reason: string) => record.notSent.push({ assetId: v.assetId, kind: "video", reason });
    const a = await assetOf(v.assetId);
    if (!a || !owner || a.userId !== owner) { skip("not this film owner's upload"); continue; }
    if (a.status !== "ready") { skip(`upload not ready (${a.status})`); continue; }
    if (a.hasFace !== false && !a.consentAt) { skip("may show a face and has no consent (tick consent on the upload to send it)"); continue; }
    const src = await deps.storage.get(a.storageKey);
    const probe = await probeVideo(src);
    const inSec = Math.min(v.inSec, Math.max(0, probe.duration - REF_MEDIA_LIMITS.minVideoSec));
    const outSec = Math.min(v.outSec, probe.duration, inSec + videoLeft);
    if (outSec - inSec < REF_MEDIA_LIMITS.minVideoSec) { skip(`under fal's ${REF_MEDIA_LIMITS.minVideoSec} s minimum (${(outSec - inSec).toFixed(1)} s left in the 15 s budget or the file)`); continue; }
    const size = refVideoSize(probe.width, probe.height);
    const bytes = await cutVideo(src, inSec, outSec, size);
    if (bytes.length >= MAX_VIDEO_BYTES) { skip("over fal's 50 MB after the cut"); continue; }
    const sec = round3(outSec - inSec);
    params.refVideoUrls.push(await upload(bytes, "video/mp4", `reference-${record.videos.length + 1}.mp4`));
    params.refVideoSec = round3(params.refVideoSec + sec);
    videoLeft -= sec;
    record.videos.push({ assetId: v.assetId, inSec: round3(inSec), outSec: round3(outSec), sec, ...size });
  }

  let audioLeft: number = REF_MEDIA_LIMITS.maxSec;
  for (const s of (refMedia.audios ?? []).slice(0, REF_MEDIA_LIMITS.audios)) {
    const skip = (reason: string) => record.notSent.push({ assetId: s.assetId, kind: "audio", reason });
    const a = await assetOf(s.assetId);
    if (!a || !owner || a.userId !== owner) { skip("not this film owner's upload"); continue; }
    const outSec = Math.min(s.outSec, s.inSec + audioLeft);
    if (!(outSec > s.inSec)) { skip("no seconds left in fal's 15 s audio budget"); continue; }
    const wav = await voiceSlice(await deps.storage.get(a.storageKey), s.inSec, outSec);
    if (wav.length > MAX_AUDIO_BYTES) { skip("over fal's 15 MB"); continue; }
    const sec = round3(outSec - s.inSec);
    params.refAudioUrls.push(await upload(wav, "audio/wav", `voice-${record.audios.length + 1}.wav`));
    audioLeft -= sec;
    record.audios.push({ assetId: s.assetId, inSec: s.inSec, outSec: round3(outSec), sec });
  }
  return { params, record };
}

/** The segment as fal takes it: H.264 MP4, no sound (only the motion is followed), sized into fal's pixel window. */
async function cutVideo(src: Buffer, inSec: number, outSec: number, size: { width: number; height: number }): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-ref-"));
  try {
    const input = join(dir, "in.bin"), out = join(dir, "ref.mp4");
    await writeFile(input, src);
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-ss", inSec.toFixed(3), "-i", input, "-t", (outSec - inSec).toFixed(3), "-an", "-vf", `scale=${size.width}:${size.height}:flags=lanczos,setsar=1`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out]);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;
