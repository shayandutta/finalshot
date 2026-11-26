import { PERFORMANCE_LIMITS, PERFORMANCE_MODEL, performanceUsd, WORLD_EDIT_LIMITS, WORLD_EDIT_MODEL, worldEditUsd } from "@frameloop/shared";
import { z } from "zod";
import { PermanentError } from "../types";
import type { PerformanceTransferProvider, VideoEditProvider } from "../videoEdit/types";
import type { FalPoll } from "./lipsync";
import { falResult, falStatus, falSubmit, type FalAuth } from "./queue";
import { seedanceRefusal } from "./seedance";
import { checkFalBudget, type FalBudget } from "./spend";
import { falDownload, falUpload } from "./storage";

/**
 * Gap #19: Kling O1 Edit on fal (fal-ai/kling-video/o1/video-to-video/edit, llms.txt read 2026-11-26):
 * {prompt, video_url (.mp4/.mov, 3-10.05 s, 720-2160 px, 24-60 fps, <= 200 MB), image_urls (@Image1..), keep_audio}
 * -> {video}. $0.168 per second. Licence row on the model page: "Commercial use via fal partnership".
 * Gap #20: Kling 3 Motion Control on fal (fal-ai/kling-video/v3/standard/motion-control, same day):
 * {image_url, video_url, character_orientation "image" (<= 10 s) | "video" (<= 30 s), prompt, keep_original_sound}
 * -> {video}. $0.126 per second. "Commercial use" badge.
 * Both: the fal cap (FAL_MAX_USD) is checked before anything is uploaded; files go up to fal storage (falUpload); a
 * content refusal is a PermanentError; the safety checker stays on (never sent as false).
 */
const Result = z.object({ video: z.object({ url: z.string().url() }) }).passthrough();

async function runFal(auth: FalAuth, model: string, body: Record<string, unknown>, poll: FalPoll, id: string): Promise<{ video: Buffer; providerJobId: string }> {
  const refusal = (err: Error) => {
    const r = seedanceRefusal(err.message);
    return r ? new PermanentError(r.replace(/^Seedance refused this shot/, `${id} refused this clip`)) : err;
  };
  let jobId: string;
  try { jobId = await falSubmit(auth, model, body); } catch (err) { throw refusal(err as Error); }
  const started = Date.now();
  for (;;) {
    const s = await falStatus(auth, jobId);
    if (s.status === "COMPLETED") {
      if (s.error) throw refusal(new Error(`fal: ${s.error}`));
      let raw: unknown;
      try { raw = await falResult(auth, jobId); } catch (err) { throw refusal(err as Error); }
      const parsed = Result.safeParse(raw);
      if (!parsed.success) throw new PermanentError(`${id}: fal returned no video`);
      return { video: await falDownload(parsed.data.video.url, auth.fetchFn), providerJobId: jobId };
    }
    if (Date.now() - started > (poll.timeoutMs ?? 15 * 60_000)) throw new PermanentError(`${id}: no result after ${Math.round((poll.timeoutMs ?? 900_000) / 60_000)} min`);
    await new Promise((r) => setTimeout(r, poll.sleepMs ?? 5000));
  }
}

const isPng = (b: Buffer) => b.length > 8 && b.readUInt32BE(0) === 0x89504e47;

export class FalKlingVideoEdit implements VideoEditProvider {
  readonly id: string;
  readonly limits = { ...WORLD_EDIT_LIMITS };
  constructor(private readonly auth: FalAuth, private readonly budget?: FalBudget, private readonly poll: FalPoll = {}, readonly model: string = WORLD_EDIT_MODEL) {
    this.id = `fal:${model}`;
  }

  usd(sec: number): number {
    return worldEditUsd(sec);
  }

  async edit(input: { video: Buffer; videoSec: number; prompt: string; refImages?: Buffer[] }): Promise<{ video: Buffer; costUsd: number; providerJobId: string }> {
    const L = this.limits;
    if (!input.video.length) throw new PermanentError(`${this.id}: no source video`);
    if (input.videoSec < L.minSec || input.videoSec > L.maxSec) throw new PermanentError(`${this.id}: the source is ${input.videoSec.toFixed(2)} s, outside fal's ${L.minSec}-${L.maxSec} s`);
    if (input.video.length > L.maxBytes) throw new PermanentError(`${this.id}: the source is over fal's 200 MB`);
    if (!input.prompt.trim()) throw new PermanentError(`${this.id}: no prompt`);
    const usd = this.usd(input.videoSec);
    checkFalBudget(this.budget, usd);
    const images = (input.refImages ?? []).slice(0, L.maxRefImages);
    const videoUrl = await falUpload(this.auth, input.video, "video/mp4", "source.mp4");
    const imageUrls: string[] = [];
    for (const [i, img] of images.entries()) imageUrls.push(await falUpload(this.auth, img, isPng(img) ? "image/png" : "image/jpeg", `world-${i + 1}.${isPng(img) ? "png" : "jpg"}`));
    const body = { prompt: input.prompt, video_url: videoUrl, ...(imageUrls.length ? { image_urls: imageUrls } : {}), keep_audio: false };
    const r = await runFal(this.auth, this.model, body, this.poll, this.id);
    return { ...r, costUsd: usd };
  }
}

export class FalKlingMotionControl implements PerformanceTransferProvider {
  readonly id: string;
  readonly limits = { minSec: PERFORMANCE_LIMITS.minSec, maxSec: PERFORMANCE_LIMITS.maxSec };
  constructor(private readonly auth: FalAuth, private readonly budget?: FalBudget, private readonly poll: FalPoll = {}, readonly model: string = PERFORMANCE_MODEL) {
    this.id = `fal:${model}`;
  }

  usd(sec: number): number {
    return performanceUsd(sec);
  }

  async transfer(input: { image: Buffer; performance: Buffer; performanceSec: number; prompt?: string }): Promise<{ video: Buffer; costUsd: number; providerJobId: string }> {
    const L = this.limits;
    if (!input.image.length) throw new PermanentError(`${this.id}: no character image`);
    if (!input.performance.length) throw new PermanentError(`${this.id}: no performance clip`);
    if (input.performanceSec < L.minSec || input.performanceSec > L.maxSec) throw new PermanentError(`${this.id}: the performance is ${input.performanceSec.toFixed(2)} s, outside ${L.minSec}-${L.maxSec} s ("image" orientation: 10 s max on fal)`);
    const usd = this.usd(input.performanceSec);
    checkFalBudget(this.budget, usd);
    const imageUrl = await falUpload(this.auth, input.image, isPng(input.image) ? "image/png" : "image/jpeg", isPng(input.image) ? "character.png" : "character.jpg");
    const videoUrl = await falUpload(this.auth, input.performance, "video/mp4", "performance.mp4");
    // "image": the output keeps the keyframe's orientation / framing and follows camera moves (fal page); no sound back
    const body = { image_url: imageUrl, video_url: videoUrl, character_orientation: "image", keep_original_sound: false, ...(input.prompt?.trim() ? { prompt: input.prompt.trim() } : {}) };
    const r = await runFal(this.auth, this.model, body, this.poll, this.id);
    return { ...r, costUsd: usd };
  }
}
