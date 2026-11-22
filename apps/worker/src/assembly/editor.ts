import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { FILM } from "./assemble";
import { AUDIO_XFADE_SEC, buildEdl, entryFrames, FILM_FPS, type Edl, type ShotPlan } from "./edl";
import { gradeLut, lutToCube, matchLut, MATCH_STRENGTH_MAX, type LabStats } from "./look";
import { measureClip, windowLabStats } from "./measure";

const run = promisify(execFile);

/**
 * The editor pass (docs/EDITOR_PASS.md steps 1 + 3) is OFF by default until the Ridge side-by-side is
 * reviewed: EDITOR_PASS=1 turns it on for every film, a film's params.editorPass = true / false overrides.
 * Off -> assembleFilm (the plain stitch), unchanged.
 */
export function editorPassEnabled(env: NodeJS.ProcessEnv, filmParam?: boolean): boolean {
  if (filmParam === false) return false;
  return filmParam === true || env.EDITOR_PASS === "1";
}

async function probeAudio(file: string): Promise<boolean> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", file]);
  return stdout.split("\n").some((l) => l.trim() === "audio");
}

export interface CutOptions {
  size?: { width: number; height: number };
  hasAudio?: (boolean | undefined)[];
  /** per-clip colour match toward the hero (LabStats of the clip's window and of the hero's); omitted = none */
  match?: { stats: LabStats[]; heroIndex: number; strength?: number };
  /** one grade over the whole film (A7 grade v2); false when the A7 finisher grades it later */
  grade?: boolean;
}

/**
 * Cut the film from an EDL in ONE ffmpeg pass (the plain stitch's per-clip treatment is kept:
 * deflicker, scale + crop to the film size, constant 24 fps, yuv420p, an exact frame count):
 * - each clip is trimmed to its window [inSec, outSec) before anything else,
 * - colour-matched toward the hero (a computed 3D LUT per clip, lut3d), when asked,
 * - joined by hard cuts (concat) or dissolves (xfade, only when the EDL says so),
 * - audio: a 30 ms crossfade at every hard cut (the outgoing clip carries 30 ms more audio, so audio
 *   and picture stay the same length), an equal-length crossfade under each dissolve,
 * - one grade over the whole film (lut3d), then the fade in from black and the fade out (picture + sound).
 * Output: H.264 + AAC, constant 24 fps, +faststart. Duration = entryFrames(edl).total / 24.
 */
export async function cutFilm(clips: Buffer[], edl: Edl, opts: CutOptions = {}): Promise<Buffer> {
  const { width: W, height: H } = opts.size ?? FILM;
  if (clips.length !== edl.entries.length || clips.length === 0) throw new Error(`EDL has ${edl.entries.length} entries for ${clips.length} clips`);
  const { frames, overlap, total } = entryFrames(edl);
  const dir = await mkdtemp(join(tmpdir(), "frameloop-edit-"));
  try {
    const inputs: string[] = [];
    const filters: string[] = [];
    let n = 0;
    const esc = (p: string) => p.replace(/[\\:']/g, "\\$&");
    if (opts.grade) await writeFile(join(dir, "grade.cube"), lutToCube(gradeLut(), "frameloop grade v2"));
    for (const [i, clip] of clips.entries()) {
      const e = edl.entries[i]!;
      const file = join(dir, `in${i}.mp4`);
      await writeFile(file, clip);
      const F = frames[i]!;
      // the outgoing clip of a hard cut carries 30 ms more audio for the crossfade
      const next = edl.entries[i + 1];
      const audioSec = F / FILM_FPS + (next && next.cutIn !== "dissolve" ? AUDIO_XFADE_SEC : 0);
      let look = "";
      if (opts.match && i !== opts.match.heroIndex) {
        const cube = join(dir, `match${i}.cube`);
        await writeFile(cube, lutToCube(matchLut(opts.match.stats[i]!, opts.match.stats[opts.match.heroIndex]!, opts.match.strength ?? MATCH_STRENGTH_MAX), `match ${e.shotId}`));
        look = `lut3d=file='${esc(cube)}':interp=tetrahedral,`;
      }
      const v = n++;
      inputs.push("-i", file);
      filters.push(
        `[${v}:v]trim=start=${e.inSec.toFixed(4)}:end=${(e.outSec + 0.5).toFixed(4)},setpts=PTS-STARTPTS,deflicker=mode=pm:size=5,scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${FILM_FPS},${look}format=yuv420p,tpad=stop_mode=clone:stop_duration=1,trim=end_frame=${F},setpts=PTS-STARTPTS,settb=1/${FILM_FPS}[v${i}]`,
      );
      if (opts.hasAudio?.[i] ?? (await probeAudio(file))) {
        filters.push(`[${v}:a]atrim=start=${e.inSec.toFixed(4)},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=end=${audioSec.toFixed(6)},asetpts=PTS-STARTPTS[a${i}]`);
      } else {
        const a = n++;
        inputs.push("-f", "lavfi", "-t", audioSec.toFixed(6), "-i", "anullsrc=r=48000:cl=stereo");
        filters.push(`[${a}:a]aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=end=${audioSec.toFixed(6)},asetpts=PTS-STARTPTS[a${i}]`);
      }
    }
    // join, left to right
    let v = "v0", a = "a0", at = frames[0]!; // frames so far
    for (let i = 1; i < clips.length; i++) {
      const e = edl.entries[i]!;
      if (e.cutIn === "dissolve") {
        const d = overlap[i]! / FILM_FPS;
        filters.push(`[${v}][v${i}]xfade=transition=fade:duration=${d.toFixed(6)}:offset=${((at - overlap[i]!) / FILM_FPS).toFixed(6)},settb=1/${FILM_FPS}[vj${i}]`);
        filters.push(`[${a}][a${i}]acrossfade=d=${d.toFixed(6)}:c1=tri:c2=tri[aj${i}]`);
        at += frames[i]! - overlap[i]!;
      } else {
        filters.push(`[${v}][v${i}]concat=n=2:v=1:a=0,settb=1/${FILM_FPS}[vj${i}]`);
        filters.push(`[${a}][a${i}]acrossfade=d=${AUDIO_XFADE_SEC}:c1=tri:c2=tri[aj${i}]`);
        at += frames[i]!;
      }
      v = `vj${i}`; a = `aj${i}`;
    }
    const T = total / FILM_FPS;
    const first = edl.entries[0]!;
    const fadeIn = first.cutIn === "fade_in" ? first.cutInSec ?? 0 : 0;
    const fadeOut = edl.fadeOutSec;
    const vf = [
      ...(opts.grade ? [`lut3d=file='${esc(join(dir, "grade.cube"))}':interp=tetrahedral`] : []),
      ...(fadeIn ? [`fade=t=in:st=0:d=${fadeIn}`] : []),
      ...(fadeOut ? [`fade=t=out:st=${(T - fadeOut).toFixed(6)}:d=${fadeOut}`] : []),
      "format=yuv420p", `trim=end_frame=${total}`, "setpts=PTS-STARTPTS",
    ];
    const af = [...(fadeIn ? [`afade=t=in:st=0:d=${fadeIn}`] : []), ...(fadeOut ? [`afade=t=out:st=${(T - fadeOut).toFixed(6)}:d=${fadeOut}`] : []), `apad`, `atrim=end=${T.toFixed(6)}`, "asetpts=PTS-STARTPTS"];
    filters.push(`[${v}]${vf.join(",")}[v]`, `[${a}]${af.join(",")}[a]`);
    const out = join(dir, "film.mp4");
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...inputs,
      "-filter_complex", filters.join(";"),
      "-map", "[v]", "-map", "[a]",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-r", String(FILM_FPS), "-fps_mode", "cfr",
      "-video_track_timescale", String(FILM_FPS * 1000),
      "-c:a", "aac", "-ar", "48000", "-ac", "2",
      "-movflags", "+faststart", out], { maxBuffer: 10 * 1024 * 1024 });
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export interface EditShot extends Omit<ShotPlan, "clipSec"> {
  clip: Buffer;
  keyframe: Buffer;
  clipFlaggedDrift?: boolean;
  hasAudio?: boolean;
}

/**
 * The whole editor pass: measure every clip against its keyframe, build the EDL, measure each window's
 * colour, then cut (colour match toward the hero + one grade). $0: ffmpeg only, no model, no LLM.
 */
export async function editFilm(shots: EditShot[], opts: { size?: { width: number; height: number }; grade?: boolean; match?: boolean } = {}): Promise<{ film: Buffer; edl: Edl }> {
  const measures = await Promise.all(shots.map((s) => measureClip(s.clip, s.keyframe, s.clipFlaggedDrift)));
  const grade = opts.grade ?? true, doMatch = opts.match ?? true;
  const edl = buildEdl(
    shots.map((s, i) => ({ id: s.id, plannedSec: s.plannedSec, payoff: s.payoff, timePasses: s.timePasses, continues: s.continues, clipSec: measures[i]!.ssim.length / measures[i]!.fps, measure: measures[i]! })),
    { grade: grade ? "a7-v2" : "none", match: doMatch ? MATCH_STRENGTH_MAX : 0 },
  );
  const heroIndex = edl.entries.findIndex((e) => e.shotId === edl.look.heroShotId);
  const stats = doMatch ? await Promise.all(shots.map((s, i) => windowLabStats(s.clip, edl.entries[i]!.inSec, edl.entries[i]!.outSec))) : [];
  const film = await cutFilm(shots.map((s) => s.clip), edl, {
    size: opts.size,
    hasAudio: shots.map((s) => s.hasAudio),
    grade,
    ...(doMatch ? { match: { stats, heroIndex } } : {}),
  });
  return { film, edl };
}
