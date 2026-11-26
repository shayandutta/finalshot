/**
 * Gaps #19 / #20: a shot_video made FROM the user's own video instead of generated (docs/research/
 * VIDEO_EDIT_AND_PERFORMANCE.md). Runs before the generated route; ANY problem (flag off, no provider, no consent, the
 * segment outside the model's limits, the film budget, a vendor error or refusal) returns no clip and a record saying
 * why, and the shot is generated as before: never a failed film.
 *
 * #19 world edit (params.worldEdit, WORLD_EDIT=1): the real video's segment under this world-B shot is cut ($0, ffmpeg:
 * H.264, no sound, the short side >= 720 px, the long side <= 2160 px, 24-60 fps) and edited on Kling O1 Edit with the
 * world-B place plate as @Image1 (else the shot's keyframe). The person, motion and mouth stay real; the voice track
 * under the film is the same real audio, so no lip sync runs on it.
 * #20 performance (params.performance, PERFORMANCE_TRANSFER=1): the user's own clip drives the shot's approved keyframe
 * on Kling 3 Motion Control.
 * Both need the clip to be the film owner's own upload WITH consent recorded (it shows a person: `hasFace` alone is not
 * enough). The record names asset ids + seconds, never links. One fal ledger line per paid call.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { performancePrompt, performanceTransferOn, worldEditOn, worldEditPrompt, type PerformanceClip, type WorldEditParam } from "@frameloop/shared";
import type { PerformanceTransferProvider, VideoEditProvider } from "@frameloop/providers";
import type { Deps } from "../deps";
import { probeVideo } from "../media/frames";
import { completeJob } from "./finalize";
import { lipSyncClip } from "./lipSyncStep";

const run = promisify(execFile);

export interface AltClipRecord {
  route: "world_edit" | "performance";
  /** true = this shot's clip is the edit / transfer; false = generated as before (reason says why) */
  used: boolean;
  reason: string;
  provider?: string;
  assetId: string;
  inSec: number;
  outSec: number;
  sec?: number;
  /** world edit: what went in as @Image1 */
  refImage?: "place_plate" | "keyframe" | "none";
  part?: PerformanceClip["part"];
  sentSize?: { width: number; height: number; fps: number };
  costUsd?: number;
  providerJobId?: string;
}

type StepDeps = Pick<Deps, "prisma" | "storage" | "logger"> & { videoEdit?: VideoEditProvider; performance?: PerformanceTransferProvider };
type ParentNode = { id: string; type: string; outputKey: string | null };

export interface AltClipOpts {
  env?: Record<string, string | undefined>;
  /** the fal ledger line (the caller passes appendFalSpend) */
  ledger?: (item: string, usd: number, source: string) => void;
  /** FILM_BUDGET_USD: does the film have room for this paid call? */
  room?: (usd: number) => Promise<boolean>;
}

/** Try the world-edit / performance route for this shot. No params = nothing to do (undefined). */
export async function altClip(deps: StepDeps, job: { id: string; projectId: string; nodeId: string; planKey?: string | null; params: unknown }, parents: ParentNode[], opts: AltClipOpts = {}): Promise<{ bytes?: Buffer; costUsd: number; record: AltClipRecord } | undefined> {
  const p = (job.params ?? {}) as { worldEdit?: WorldEditParam; performance?: PerformanceClip; motionPrompt?: string };
  const env = opts.env ?? process.env;
  if (p.worldEdit) return worldEdit(deps, job, parents, p.worldEdit, env, opts);
  if (p.performance) return performance(deps, job, parents, p.performance, p.motionPrompt, env, opts);
  return undefined;
}

/** The film owner's own ready upload with consent recorded, or why not. */
async function consentedSource(deps: StepDeps, projectId: string, assetId: string): Promise<{ key: string } | { why: string }> {
  const [asset, project] = await Promise.all([
    deps.prisma.userAsset.findUnique({ where: { id: assetId }, select: { userId: true, storageKey: true, status: true, consentAt: true } }),
    deps.prisma.project.findUnique({ where: { id: projectId }, select: { userId: true } }),
  ]);
  if (!asset || !project || asset.userId !== project.userId) return { why: "the video is not this film owner's upload" };
  if (asset.status !== "ready") return { why: `the video is not ready (${asset.status})` };
  if (!asset.consentAt) return { why: "the video shows a person and has no consent (tick consent on the upload to use it)" };
  return { key: asset.storageKey };
}

async function worldEdit(deps: StepDeps, job: { id: string; projectId: string; nodeId: string; planKey?: string | null }, parents: ParentNode[], we: WorldEditParam, env: Record<string, string | undefined>, opts: AltClipOpts) {
  const base = { route: "world_edit" as const, assetId: we.assetId, inSec: we.inSec, outSec: we.outSec };
  const skip = (reason: string, extra: Partial<AltClipRecord> = {}) => ({ costUsd: 0, record: { ...base, used: false, reason: `${reason}: generated instead`, ...extra } });
  if (!worldEditOn(env)) return skip("WORLD_EDIT is off");
  const provider = deps.videoEdit;
  if (!provider) return skip("no video-edit provider (FAL_KEY not set)");
  try {
    const src = await consentedSource(deps, job.projectId, we.assetId);
    if ("why" in src) return skip(src.why);
    const source = await deps.storage.get(src.key);
    const probe = await probeVideo(source);
    if (we.outSec > probe.duration + 0.05) return skip(`the real video ends at ${probe.duration.toFixed(1)} s, before this shot's segment (${we.inSec}-${we.outSec} s)`);
    const sec = Math.round((we.outSec - we.inSec) * 1000) / 1000;
    if (sec < provider.limits.minSec || sec > provider.limits.maxSec) return skip(`${sec} s is outside the edit model's ${provider.limits.minSec}-${provider.limits.maxSec} s`);
    const size = editSize(probe.width, probe.height, provider.limits);
    if (!size) return skip(`the video's ${probe.width}x${probe.height} cannot fit the edit model's ${provider.limits.minSidePx}-${provider.limits.maxSidePx} px window`);
    const fps = clampFps(await frameRate(source), provider.limits.minFps, provider.limits.maxFps);
    const usd = provider.usd(sec);
    if (opts.room && !(await opts.room(usd))) return skip(`the film would pass FILM_BUDGET_USD with this edit ($${usd.toFixed(2)})`);
    const video = await cutFit(source, we.inSec, we.outSec, { ...size, fps });
    if (video.length > provider.limits.maxBytes) return skip("over the edit model's file size after the cut");
    const ref = await placeImage(deps, parents);
    const r = await provider.edit({ video, videoSec: sec, prompt: worldEditPrompt(we.place, !!ref.png), ...(ref.png ? { refImages: [ref.png] } : {}) });
    try { opts.ledger?.(`world edit ${sec.toFixed(1)}s ${size.width}x${size.height} shot ${job.planKey ?? job.nodeId} (${job.id})`, r.costUsd, "segment seconds x $0.168 (fal-ai/kling-video/o1/video-to-video/edit llms.txt, read 2026-11-26)"); } catch (err) { deps.logger.warn({ err: (err as Error).message }, "world-edit ledger line not written"); }
    return { bytes: r.video, costUsd: r.costUsd, record: { ...base, used: true, reason: "the real segment edited into the planned place", provider: provider.id, sec, refImage: ref.kind, sentSize: { ...size, fps }, costUsd: r.costUsd, ...(r.providerJobId ? { providerJobId: r.providerJobId } : {}) } };
  } catch (err) {
    return skip(`world edit failed (${(err as Error).message.slice(0, 200)})`);
  }
}

async function performance(deps: StepDeps, job: { id: string; projectId: string; nodeId: string; planKey?: string | null }, parents: ParentNode[], pc: PerformanceClip, action: string | undefined, env: Record<string, string | undefined>, opts: AltClipOpts) {
  const base = { route: "performance" as const, assetId: pc.assetId, inSec: pc.inSec, outSec: pc.outSec, part: pc.part };
  const skip = (reason: string) => ({ costUsd: 0, record: { ...base, used: false, reason: `${reason}: generated instead` } });
  if (!performanceTransferOn(env)) return skip("PERFORMANCE_TRANSFER is off");
  const provider = deps.performance;
  if (!provider) return skip("no performance-transfer provider (FAL_KEY not set)");
  try {
    const keyframe = parents.find((x) => x.type === "shot_keyframe" && x.outputKey);
    if (!keyframe) return skip("no approved keyframe to drive");
    const src = await consentedSource(deps, job.projectId, pc.assetId);
    if ("why" in src) return skip(src.why);
    const source = await deps.storage.get(src.key);
    const probe = await probeVideo(source);
    const outSec = Math.min(pc.outSec, probe.duration);
    const sec = Math.round((outSec - pc.inSec) * 1000) / 1000;
    if (sec < provider.limits.minSec || sec > provider.limits.maxSec) return skip(`${sec} s of performance is outside the model's ${provider.limits.minSec}-${provider.limits.maxSec} s`);
    const usd = provider.usd(sec);
    if (opts.room && !(await opts.room(usd))) return skip(`the film would pass FILM_BUDGET_USD with this transfer ($${usd.toFixed(2)})`);
    const size = editSize(probe.width, probe.height, { minSidePx: 2, maxSidePx: 2160 }) ?? { width: probe.width, height: probe.height };
    const clip = await cutFit(source, pc.inSec, outSec, { ...size, fps: clampFps(await frameRate(source), 24, 60) });
    const r = await provider.transfer({ image: await deps.storage.get(keyframe.outputKey!), performance: clip, performanceSec: sec, prompt: performancePrompt(pc.part, action) });
    try { opts.ledger?.(`performance transfer ${sec.toFixed(1)}s shot ${job.planKey ?? job.nodeId} (${job.id})`, r.costUsd, "performance seconds x $0.126 (fal-ai/kling-video/v3/standard/motion-control llms.txt, read 2026-11-26)"); } catch (err) { deps.logger.warn({ err: (err as Error).message }, "performance ledger line not written"); }
    return { bytes: r.video, costUsd: r.costUsd, record: { ...base, outSec: Math.round(outSec * 1000) / 1000, used: true, reason: "the user's performance drove the approved keyframe", provider: provider.id, sec, costUsd: r.costUsd, ...(r.providerJobId ? { providerJobId: r.providerJobId } : {}) } };
  } catch (err) {
    return skip(`performance transfer failed (${(err as Error).message.slice(0, 200)})`);
  }
}

/**
 * Keep the edited / transferred clip as the shot's output: a performance clip with a spoken line is lip-synced like a
 * generated one (a world-edit clip keeps its real mouth on the real voice: no lip sync); the job record says which route
 * made it (`worldEdit` / `performance`), its provider and cost.
 */
export async function keepAltClip(deps: Deps, job: { id: string; projectId: string; nodeId: string; planKey?: string | null; modelId: string; params: unknown }, alt: { bytes: Buffer; costUsd: number; record: AltClipRecord }, ledger?: (item: string, usd: number) => void): Promise<void> {
  let bytes = alt.bytes, costUsd = alt.costUsd;
  let lipSync: unknown;
  if (alt.record.route === "performance") {
    const ls = await lipSyncClip(deps, job, bytes, ledger);
    if (ls.record) { bytes = ls.bytes; costUsd += ls.costUsd; lipSync = ls.record; }
  }
  const request = { modelId: alt.record.provider ?? job.modelId, routedFrom: job.modelId, [alt.record.route === "world_edit" ? "worldEdit" : "performance"]: alt.record, ...(lipSync ? { lipSync } : {}) };
  await deps.prisma.job.update({ where: { id: job.id }, data: { request: request as object } });
  await completeJob(deps, job.id, { bytes, ext: "mp4", contentType: "video/mp4", costUsd });
}

/** The record key on the job request for a route. */
export const altRecordKey = (r: AltClipRecord) => (r.route === "world_edit" ? "worldEdit" : "performance");

/** @Image1 for the world edit: the world-B place plate (no person in it), else the shot's keyframe. */
async function placeImage(deps: StepDeps, parents: ParentNode[]): Promise<{ png?: Buffer; kind: "place_plate" | "keyframe" | "none" }> {
  const keyframe = parents.find((x) => x.type === "shot_keyframe" && x.outputKey);
  if (keyframe) {
    const into = await deps.prisma.edge.findMany({ where: { toNodeId: keyframe.id }, include: { from: true } }).catch(() => []);
    const plate = (into as { from: ParentNode & { status?: string } }[]).map((e) => e.from).find((n) => n.type === "location_ref" && n.outputKey?.endsWith(".png") && (n.status === undefined || n.status === "succeeded"));
    if (plate) return { png: await deps.storage.get(plate.outputKey!), kind: "place_plate" };
    return { png: await deps.storage.get(keyframe.outputKey!), kind: "keyframe" };
  }
  return { kind: "none" };
}

/** Even size with the aspect kept: short side >= minSidePx, long side <= maxSidePx; undefined when both cannot hold. Pure. */
export function editSize(width: number, height: number, L: { minSidePx: number; maxSidePx: number }): { width: number; height: number } | undefined {
  if (!(width > 0 && height > 0)) return undefined;
  const lo = Math.min(width, height), hi = Math.max(width, height);
  let k = 1;
  if (lo < L.minSidePx) k = L.minSidePx / lo;
  if (hi * k > L.maxSidePx) k = L.maxSidePx / hi;
  if (lo * k < L.minSidePx - 0.5) return undefined; // a very wide video: both limits cannot hold
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  let w = even(width * k), h = even(height * k);
  if (Math.min(w, h) < L.minSidePx) { if (w < h) w += 2; else h += 2; } // rounding down under the floor
  return { width: w, height: h };
}

export const clampFps = (fps: number, lo: number, hi: number) => (Number.isFinite(fps) && fps > 0 ? Math.min(hi, Math.max(lo, Math.round(fps * 1000) / 1000)) : 30);

/** The source's frame rate (ffprobe r_frame_rate), NaN when unknown. */
export async function frameRate(video: Buffer): Promise<number> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-fps-"));
  try {
    const f = join(dir, "v.mp4");
    await writeFile(f, video);
    const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate", "-of", "default=nw=1:nk=1", f]);
    const [n, d] = stdout.trim().split("/").map(Number);
    return d ? n! / d : Number(n);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** The segment as the model takes it: H.264 MP4, no sound, sized and at a frame rate inside its window. */
export async function cutFit(src: Buffer, inSec: number, outSec: number, to: { width: number; height: number; fps: number }): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-vedit-"));
  try {
    const input = join(dir, "in.bin"), out = join(dir, "out.mp4");
    await writeFile(input, src);
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-ss", inSec.toFixed(3), "-i", input, "-t", (outSec - inSec).toFixed(3), "-an", "-vf", `scale=${to.width}:${to.height}:flags=lanczos,setsar=1,fps=${to.fps}`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out]);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

