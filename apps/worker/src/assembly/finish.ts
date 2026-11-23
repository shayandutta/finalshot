import { ModalFinishAdapter, NetworkDownError, type FilmFinisher, type FilmSegment, type FinishOptions, type PlaceLook } from "@frameloop/providers";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Logger } from "pino";
import { FILM } from "./assemble";
import { entryFrames, type Edl } from "./edl";

const run = promisify(execFile);

/**
 * A7 finishing (docs/A7_FINISHING.md): after assembly, interpolate each shot to 24 fps and apply one grade
 * (optionally a plain resize to exact 1080p, FINISH_RESIZE_1080=1). OFF by default until the look is approved:
 * FINISH_ENABLED=1 turns it on for every film, a film's params.finish = true / false overrides.
 * Off -> the assembled film is returned untouched (same Buffer). Any failure -> the un-finished film,
 * with the reason recorded.
 */
export interface FinishOutcome {
  film: Buffer;
  /** what happened, for the job record; undefined when finishing is off (nothing recorded) */
  record?: { applied: boolean; provider?: string; reason?: string; seconds?: Record<string, number>; size?: [number, number]; usd?: number; rawKey?: string };
}

/** Shayan's pick from the face panels (option C without grain): lanczos + this mild luma unsharp. */
export const RESIZE_UNSHARP = 0.35;

/**
 * Resizing is its own switch, off by default: FINISH_RESIZE_1080=1 -> lanczos to exact 1920x1080 /
 * 1080x1920 (minimal centre crop) + a mild luma unsharp (plain lanczos looked too soft). Not AI
 * upscaling: the AI upscalers made faces waxy and turned a green smudge into a green eye (2026-11-21
 * face A/B), so they're parked until after the beta. No grain.
 */
export function finishOptions(env: NodeJS.ProcessEnv): FinishOptions {
  const o: FinishOptions = env.FINISH_RESIZE_1080 === "1" ? { upscale: true, upscaler: "lanczos", unsharp: RESIZE_UNSHARP } : { upscale: false };
  // FINISH_MOTION_BLUR=1: RIFE to 48 fps, frame pairs blended to 24 fps (a 180-degree shutter); off until the look is approved
  if (env.FINISH_MOTION_BLUR === "1") o.motionBlur = true;
  // GRADE_V3=1: contrast-preserving grade, black point kept, no global teal, one look per place; off until approved
  if (env.GRADE_V3 === "1") o.gradeV3 = true;
  return o;
}

/**
 * Grade v3: a place's look from its light and time of day (the plan's words). Order matters: neon first, clear blue
 * cues (blue hour, after sunset, moonlight, cool light), then golden (sun low, fire, candles), then dusk/night, then
 * overcast; anything else is neutral.
 */
export function placeLook(light?: string | null, time?: string | null): PlaceLook {
  const t = `${light ?? ""} ${time ?? ""}`.toLowerCase();
  if (/\bneon\b|\bcyberpunk\b|\bsigns? glow|\bled\b|nightclub|club light/.test(t)) return "neon_night";
  if (/blue hour|after sunset|moon|\bcool\b|\bblue light/.test(t)) return "blue_dusk";
  if (/golden|sunset|sunrise|\bdawn\b|late afternoon|low sun|\bcandle|lantern|firelight|\bfire\b|\bwarm\b|\bamber\b|tungsten/.test(t)) return "golden";
  if (/\bdusk\b|blue hour|twilight|moon|\bnight\b|after dark|midnight/.test(t)) return "blue_dusk";
  if (/overcast|cloudy|\bgr[ae]y sky|\bfog|\bmist|\brain|drizzle|diffuse|soft daylight|flat light/.test(t)) return "overcast";
  return "neutral";
}

/** A shot video's place look, from its params (a v2 spec's light/time, else the older params.light). */
export function shotLook(params: unknown): PlaceLook {
  const p = (params ?? {}) as { spec?: { light?: string; time?: string }; light?: string; time?: string };
  return placeLook(p.spec?.light ?? p.light, p.spec?.time ?? p.time);
}

/** Every segment of a shot gets that shot's look (an overlap takes the incoming shot's). Same length in and out. */
export function withLooks(segments: FilmSegment[], looks: (PlaceLook | undefined)[]): FilmSegment[] {
  return segments.map((s, i) => (looks[i] ? { ...s, look: looks[i] } : s));
}

/** Where the un-finished (raw) film is kept next to the finished one, so both can be compared. */
export const rawFilmKey = (finishedKey: string) => finishedKey.replace(/\.mp4$/, "") + ".raw.mp4";

export function finishEnabled(env: NodeJS.ProcessEnv, filmParam?: boolean): boolean {
  if (filmParam === false) return false;
  return filmParam === true || env.FINISH_ENABLED === "1";
}

/** The finisher from env (Modal), or null when the endpoint isn't configured. */
export function finisherFromEnv(env: NodeJS.ProcessEnv): FilmFinisher | null {
  if (!env.MODAL_FINISH_URL || !env.MODAL_PROXY_KEY || !env.MODAL_PROXY_SECRET) return null;
  return new ModalFinishAdapter({ url: env.MODAL_FINISH_URL, proxyKey: env.MODAL_PROXY_KEY, proxySecret: env.MODAL_PROXY_SECRET });
}

/**
 * The film's shots in film frames, as assembleFilm cuts them (round(duration * 24) each), with each
 * clip's own frame rate, so the finisher interpolates inside a shot and never across a cut.
 */
export function filmSegments(clips: { duration: number; fps: number; frames?: number }[]): FilmSegment[] {
  return clips.map((c) => ({ frames: Math.max(1, Math.round(c.duration * FILM.fps)), srcFps: c.fps, srcFrames: c.frames }));
}

/**
 * The film's shots as the EDITOR cut them (inSec..outSec per entry, 24 fps), with each clip's own frame rate and
 * the unique source frames in that window, so the finisher drops the repeated frames and interpolates inside each
 * shot. Full-clip segments did not sum to the cut film, so the finisher left the timing alone and the 16 fps clips
 * were never smoothed (Desert Sunset, 2026-11-22). null when an entry's clip fps is unknown.
 */
export function edlSegments(edl: Edl, fpsByShot: Map<string, number>, lookByShot?: Map<string, PlaceLook>): FilmSegment[] | null {
  // dissolves / whips / wipes overlap two shots (xfade): the film is shorter than the entries' sum. Each overlap is
  // its own segment (already 24 fps film frames, never interpolated across: two shots are on screen), and the shot
  // around it keeps its source timing through `offset` (film frames into the shot where its segment starts).
  // Before this the sum didn't match, so a film with any transition was never smoothed.
  const { frames, overlap } = entryFrames(edl);
  const out: FilmSegment[] = [];
  for (const [i, e] of edl.entries.entries()) {
    // Part 2: the end card is made at the film's 24 fps (nothing to interpolate)
    const fps = e.kind === "end_card" ? FILM.fps : fpsByShot.get(e.shotId);
    if (!fps) return null;
    const sec = e.outSec - e.inSec; // source seconds; a speed change shows them for sec / speed
    const speed = e.speed && e.speed !== 1 ? e.speed : undefined; // the finisher retimes slow motion from the real frames
    const ovIn = overlap[i]!, ovOut = overlap[i + 1] ?? 0;
    const own = frames[i]! - ovIn - ovOut;
    if (own < 1) return null; // transitions overlap each other: leave timing alone
    const look = lookByShot?.get(e.shotId);
    if (ovIn) out.push({ frames: ovIn, srcFps: FILM.fps, srcFrames: ovIn, ...(look ? { look } : {}) });
    out.push({ frames: own, srcFps: fps, srcFrames: Math.max(1, Math.round(sec * fps)), ...(speed ? { speed } : {}), ...(ovIn ? { offset: ovIn } : {}), ...(look ? { look } : {}) });
  }
  return out;
}

/** A clip's duration (as assembleFilm measures it), frame rate and frame count. */
export async function clipTiming(clip: Buffer): Promise<{ duration: number; fps: number; frames?: number }> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-finish-"));
  try {
    const f = join(dir, "c.mp4");
    await writeFile(f, clip);
    const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate,nb_frames:format=duration", "-of", "json", f]);
    const j = JSON.parse(stdout) as { streams?: { r_frame_rate?: string; nb_frames?: string }[]; format?: { duration?: string } };
    const [n = FILM.fps, d = 1] = (j.streams?.[0]?.r_frame_rate ?? "24/1").split("/").map(Number);
    const frames = Number(j.streams?.[0]?.nb_frames);
    return { duration: Number(j.format?.duration ?? 0), fps: d ? n / d : FILM.fps, frames: Number.isFinite(frames) && frames > 0 ? frames : undefined };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function finishFilm(
  film: Buffer,
  segments: FilmSegment[],
  opts: { enabled: boolean; finisher: FilmFinisher | null; logger?: Logger; options?: FinishOptions },
): Promise<FinishOutcome> {
  if (!opts.enabled) return { film };
  if (!opts.finisher) {
    const reason = "finishing is on but MODAL_FINISH_URL / MODAL_PROXY_KEY / MODAL_PROXY_SECRET are not set";
    opts.logger?.warn({ reason }, "film not finished");
    return { film, record: { applied: false, reason } };
  }
  try {
    const r = await opts.finisher.finish(film, segments, opts.options ?? { upscale: false });
    if (!r.bytes.length) throw new Error("finisher returned an empty film");
    opts.logger?.info({ seconds: r.seconds, size: r.size, usd: r.usd }, "film finished");
    return { film: r.bytes, record: { applied: true, provider: opts.finisher.id, seconds: r.seconds, size: r.size, usd: r.usd } };
  } catch (err) {
    // our network is down: the assembly job pauses and finishes later (never ships unfinished for that)
    if (err instanceof NetworkDownError) throw err;
    const reason = (err as Error).message.slice(0, 500);
    opts.logger?.warn({ reason }, "film not finished; keeping the assembled film");
    return { film, record: { applied: false, provider: opts.finisher.id, reason } };
  }
}
