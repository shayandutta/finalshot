import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { isBridged } from "@frameloop/shared";
import { FILM } from "./assemble";
import { holdSpeechWindows } from "./speech";
import { AUDIO_XFADE_SEC, buildEdl, entryFrames, filmContacts, FILM_FPS, OVERLAP_CUTS, SWITCH_CUT_FRAMES, SWITCH_CUTS, switchCutColour, type Edl, type EdlOptions, type ShotPlan, type WipeStyle } from "./edl";
import { BRAND, brandFontFile, rasterizeWordmark } from "./endCard";
import { overlayTop } from "@frameloop/shared";
import { loadFont, rasterizeLine, type Font } from "./textRaster";
import { gradeLut, lutToCube, matchLut, MATCH_STRENGTH_MAX, type LabStats } from "./look";
import { measureClip, windowLabStats } from "./measure";
import { cameraFilter, cameraSource } from "./camera";
import { cutGrammar, grammarLengths, payoffHold, type EditProfile, type GrammarLine } from "./grammar";
import { actionFxEnabled, checkPhotosensitivity, entryImpacts, impactFilter, type PhotosensitivityRecord } from "./impactFx";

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
  /** told whether the end card's line could be drawn (undefined = drawn or no line) */
  cardText?: (skipped?: string) => void;
  /** told when a text overlay could not be drawn (no brand font) */
  overlayText?: (skipped: string) => void;
  /** action motion item 5 (ACTION_FX=1): the impact effects on each contact (impactFx.ts); off = the cut is unchanged */
  impacts?: boolean;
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
  const clipOf = (e: Edl["entries"][number], i: number) => e.clip ?? i;
  if (edl.entries.length === 0 || edl.entries.some((e, i) => e.kind !== "end_card" && !clips[clipOf(e, i)])) throw new Error(`EDL has ${edl.entries.length} entries for ${clips.length} clips`);
  const { frames, overlap, total } = entryFrames(edl);
  const impacts = opts.impacts ? entryImpacts(edl) : [];
  const dir = await mkdtemp(join(tmpdir(), "frameloop-edit-"));
  try {
    const inputs: string[] = [];
    const filters: string[] = [];
    let n = 0;
    const esc = (p: string) => p.replace(/[\\:']/g, "\\$&");
    if (opts.grade) await writeFile(join(dir, "grade.cube"), lutToCube(gradeLut(), "frameloop grade v2"));
    const silent = (i: number, sec: number) => {
      const a = n++;
      inputs.push("-f", "lavfi", "-t", sec.toFixed(6), "-i", "anullsrc=r=48000:cl=stereo");
      filters.push(`[${a}:a]aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=end=${sec.toFixed(6)},asetpts=PTS-STARTPTS[a${i}]`);
    };
    const files = new Map<number, { file: string; input?: number }>();
    for (const [i, e] of edl.entries.entries()) {
      const F = frames[i]!;
      // the outgoing entry of a hard cut carries 30 ms more audio for the crossfade
      const next = edl.entries[i + 1];
      const audioSec = F / FILM_FPS + (next && !OVERLAP_CUTS.includes(next.cutIn) ? AUDIO_XFADE_SEC : 0);
      if (e.kind === "end_card") {
        // Part 2 item 9: the end card, rendered by ffmpeg: brand black, the logo (rasterised wordmark), one line of text
        await endCardFilter({ dir, W, H, frames: F, text: e.card?.text, label: `v${i}`, inputs, filters, next: () => n++, ...(opts.cardText ? { report: opts.cardText } : {}) });
        silent(i, audioSec);
        continue;
      }
      const c = clipOf(e, i);
      let f = files.get(c);
      if (!f) { f = { file: join(dir, `in${c}.mp4`) }; await writeFile(f.file, clips[c]!); files.set(c, f); }
      let look = "";
      if (opts.match && c !== opts.match.heroIndex && opts.match.stats[c]) {
        const cube = join(dir, `match${i}.cube`);
        await writeFile(cube, lutToCube(matchLut(opts.match.stats[c]!, opts.match.stats[opts.match.heroIndex]!, opts.match.strength ?? MATCH_STRENGTH_MAX), `match ${e.shotId}`));
        look = `lut3d=file='${esc(cube)}':interp=tetrahedral,`;
      }
      const v = n++;
      inputs.push("-i", f.file);
      // Part 2: a speed change (setpts) after the trim; the window is in source seconds
      const speed = e.speed && e.speed !== 1 ? `setpts=(PTS-STARTPTS)/${e.speed},` : "";
      // Part 8: an editor camera move works on a larger frame (2x for a zoom, overscan for handheld), then lands on W x H
      const src = cameraSource(e.camera, W, H);
      const move = e.camera ? `${cameraFilter(e.camera, W, H, FILM_FPS)},setsar=1,format=yuv420p,setpts=PTS-STARTPTS,` : "";
      // action motion item 5: shake + zoom punch + flash + chromatic split + vignette pulse on the entry's contact
      const impact = impacts[i] ? impactFilter(impacts[i]!, W, H, FILM_FPS) : "";
      const label = e.overlay ? `v${i}o` : `v${i}`;
      // WORKFLOWS_PLAN §4c: a switch cut (flash / dip) ramps out of this entry and into the next one
      const fx = [
        ...(SWITCH_CUTS.includes(e.cutIn) ? [`fade=t=in:st=0:d=${(SWITCH_CUT_FRAMES.in / FILM_FPS).toFixed(6)}:color=${switchCutColour(e.cutIn)}`] : []),
        ...(next && SWITCH_CUTS.includes(next.cutIn) ? [`fade=t=out:st=${((F - SWITCH_CUT_FRAMES.out) / FILM_FPS).toFixed(6)}:d=${(SWITCH_CUT_FRAMES.out / FILM_FPS).toFixed(6)}:color=${switchCutColour(next.cutIn)}`] : []),
      ].map((f) => `${f},`).join("");
      filters.push(
        `[${v}:v]trim=start=${e.inSec.toFixed(4)}:end=${(e.outSec + 0.5).toFixed(4)},setpts=PTS-STARTPTS,${speed}deflicker=mode=pm:size=5,scale=${src.width}:${src.height}:force_original_aspect_ratio=increase,crop=${src.width}:${src.height},setsar=1,fps=${FILM_FPS},${look}format=yuv420p,tpad=stop_mode=clone:stop_duration=1,trim=end_frame=${F},setpts=PTS-STARTPTS,${move}${impact}${fx}settb=1/${FILM_FPS}[${label}]`,
      );
      // Part 8 social: a text line over the entry (the end card's rasteriser, brand font, with a soft shadow)
      if (e.overlay) await overlayFilter({ dir, W, H, frames: F, text: e.overlay.text, from: label, label: `v${i}`, inputs, filters, next: () => n++, ...(opts.overlayText ? { report: opts.overlayText } : {}) });
      // a silence beat or a speed change: no clip sound under it (Wan clips have none; music comes in Part 5)
      if (!e.silence && !speed && (opts.hasAudio?.[c] ?? (await probeAudio(f.file)))) {
        filters.push(`[${v}:a]atrim=start=${e.inSec.toFixed(4)},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=end=${audioSec.toFixed(6)},asetpts=PTS-STARTPTS[a${i}]`);
      } else silent(i, audioSec);
    }
    // join, left to right
    let v = "v0", a = "a0", at = frames[0]!; // frames so far
    for (let i = 1; i < edl.entries.length; i++) {
      const e = edl.entries[i]!;
      if (OVERLAP_CUTS.includes(e.cutIn)) {
        const d = overlap[i]! / FILM_FPS;
        const offset = (at - overlap[i]!) / FILM_FPS;
        const transition = e.cutIn === "whip_pan" ? "slideleft" : e.cutIn === "object_wipe" ? WIPE_XFADE[e.wipe ?? "page"] : "fade";
        filters.push(`[${v}][v${i}]xfade=transition=${transition}:duration=${d.toFixed(6)}:offset=${offset.toFixed(6)},settb=1/${FILM_FPS}[vx${i}]`);
        // Part 3 whip pan: a horizontal motion blur over the fast slide (and a frame either side)
        filters.push(e.cutIn === "whip_pan"
          ? `[vx${i}]avgblur=sizeX=${Math.max(2, Math.round(W / 12))}:sizeY=1:enable='between(t,${Math.max(0, offset - 1 / FILM_FPS).toFixed(4)},${(offset + d + 1 / FILM_FPS).toFixed(4)})'[vj${i}]`
          : `[vx${i}]null[vj${i}]`);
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

/** Part 3 object wipe templates (ffmpeg xfade): a soft-edged page sweep, curtains parting, a growing circle. */
export const WIPE_XFADE: Record<WipeStyle, string> = { page: "smoothleft", curtain: "horzopen", shape: "circleopen" };

let drawtextMemo: Promise<boolean> | undefined;
/** Whether this ffmpeg has drawtext (libfreetype). The end card no longer needs it (the line is rasterised in TS). */
export const hasDrawtext = () => (drawtextMemo ??= run("ffmpeg", ["-hide_banner", "-filters"]).then(({ stdout }) => /\sdrawtext\s/.test(stdout), () => false));

const fontMemo = new Map<string, Font[]>();
/** The brand font (Instrument Serif latin) + its latin-ext sibling for accents, loaded once. */
export function brandFonts(file: string): Font[] {
  let f = fontMemo.get(file);
  if (!f) {
    f = [file, file.replace("-latin-", "-latin-ext-")].filter((x, i, a) => a.indexOf(x) === i && existsSync(x)).map(loadFont);
    fontMemo.set(file, f);
  }
  return f;
}

/**
 * The end card's video: a brand-black frame, the wordmark (a third of the width, centred, slightly above the middle)
 * and the line in the brand font below it. The line is rasterised in TypeScript from the brand font (textRaster.ts,
 * no drawtext, no new dependency) and overlaid like the logo; without the font file report() says why.
 */
async function endCardFilter(x: { dir: string; W: number; H: number; frames: number; text?: string; label: string; inputs: string[]; filters: string[]; next: () => number; report?: (skipped?: string) => void }): Promise<void> {
  const logo = rasterizeWordmark(Math.max(2, Math.round(x.W / 3 / 2) * 2));
  const raw = join(x.dir, `logo-${x.label}.rgba`);
  await writeFile(raw, logo.rgba);
  const sec = x.frames / FILM_FPS;
  const bg = x.next();
  x.inputs.push("-f", "lavfi", "-t", (sec + 1).toFixed(4), "-i", `color=c=0x${BRAND.bg}:s=${x.W}x${x.H}:r=${FILM_FPS}`);
  const lg = x.next();
  x.inputs.push("-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${logo.width}x${logo.height}`, "-i", raw);
  const font = x.text ? brandFontFile() : undefined;
  let line: ReturnType<typeof rasterizeLine> = null;
  let why: string | undefined;
  if (x.text && font) {
    try {
      line = rasterizeLine(x.text, brandFonts(font), Math.round(x.H / 16), x.W, BRAND_TEXT_RGB);
    } catch (err) {
      why = `brand font could not be read (${(err as Error).message.slice(0, 120)}): the card shows the logo only`;
    }
  } else if (x.text) why = "brand font not found (END_CARD_FONT): the card shows the logo only";
  x.report?.(why);
  x.filters.push(`[${lg}:v]format=rgba,loop=loop=-1:size=1:start=0,setpts=N/${FILM_FPS}/TB[logo${x.label}]`);
  const tail = `trim=end_frame=${x.frames},setpts=PTS-STARTPTS,settb=1/${FILM_FPS}[${x.label}]`;
  if (!line) {
    x.filters.push(`[${bg}:v][logo${x.label}]overlay=x=(W-w)/2:y=H*0.42-h/2:shortest=1,setsar=1,format=yuv420p,${tail}`);
    return;
  }
  const txt = join(x.dir, `line-${x.label}.rgba`);
  await writeFile(txt, line.rgba);
  const tx = x.next();
  x.inputs.push("-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${line.width}x${line.height}`, "-i", txt);
  x.filters.push(`[${tx}:v]format=rgba,loop=loop=-1:size=1:start=0,setpts=N/${FILM_FPS}/TB[line${x.label}]`);
  x.filters.push(`[${bg}:v][logo${x.label}]overlay=x=(W-w)/2:y=H*0.42-h/2:shortest=1[card${x.label}]`);
  x.filters.push(`[card${x.label}][line${x.label}]overlay=x=(W-w)/2:y=H*0.62:shortest=1,setsar=1,format=yuv420p,${tail}`);
}

/** Part 8 overlay text: a sixteenth of the frame height on a 16:9 film, a twentieth of the width on a tall one. */
const overlayPx = (W: number, H: number) => Math.round(Math.min(H / 16, W / 12));

/**
 * Part 8 social format: one text line over an entry, lower third, centred, in the brand font (bone) over a dark shadow
 * a few pixels down-right. Without the brand font the entry passes through untouched and report() says why.
 */
async function overlayFilter(x: { dir: string; W: number; H: number; frames: number; text: string; from: string; label: string; inputs: string[]; filters: string[]; next: () => number; report?: (skipped: string) => void }): Promise<void> {
  const font = brandFontFile();
  let line: ReturnType<typeof rasterizeLine> = null, shadow: ReturnType<typeof rasterizeLine> = null;
  if (font) {
    try {
      const px = overlayPx(x.W, x.H);
      line = rasterizeLine(x.text, brandFonts(font), px, x.W, BRAND_TEXT_RGB);
      shadow = rasterizeLine(x.text, brandFonts(font), px, x.W, [0, 0, 0]);
    } catch (err) {
      x.report?.(`overlay "${x.text}": brand font could not be read (${(err as Error).message.slice(0, 120)})`);
    }
  } else x.report?.(`overlay "${x.text}": brand font not found (END_CARD_FONT)`);
  if (!line || !shadow) { x.filters.push(`[${x.from}]null[${x.label}]`); return; }
  const off = Math.max(2, Math.round(x.H / 240));
  // E3: inside the platform safe zone (9:16 used to sit at 74%, under the TikTok / Reels caption area)
  const top = overlayTop(x.W, x.H, line.height).toFixed(4);
  const add = async (img: { width: number; height: number; rgba: Buffer }, name: string) => {
    const f = join(x.dir, `${name}-${x.label}.rgba`);
    await writeFile(f, img.rgba);
    const k = x.next();
    x.inputs.push("-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${img.width}x${img.height}`, "-i", f);
    x.filters.push(`[${k}:v]format=rgba,loop=loop=-1:size=1:start=0,setpts=N/${FILM_FPS}/TB[${name}${x.label}]`);
  };
  await add(shadow, "shadow");
  await add(line, "text");
  x.filters.push(`[${x.from}][shadow${x.label}]overlay=x=(W-w)/2+${off}:y=H*${top}+${off}:shortest=1[sh${x.label}]`);
  x.filters.push(`[sh${x.label}][text${x.label}]overlay=x=(W-w)/2:y=H*${top}:shortest=1,format=yuv420p,trim=end_frame=${x.frames},setpts=PTS-STARTPTS,settb=1/${FILM_FPS}[${x.label}]`);
}

/** The card's text colour (bone), as RGB. */
const BRAND_TEXT_RGB = [0xf2, 0xee, 0xe6] as const;

export interface EditShot extends Omit<ShotPlan, "clipSec"> {
  clip: Buffer;
  keyframe: Buffer;
  clipFlaggedDrift?: boolean;
  hasAudio?: boolean;
  /** Part 3 morph: the generated bridge clip from this shot's last frame to the next shot's first (none yet: Wan FLF NOT deployed) */
  bridgeAfter?: Buffer;
  /** WORKFLOWS_PLAN §4h: this clip is the user's real footage: the generated shots are graded toward it */
  real?: boolean;
  /** lip-sync stream: the shot speaks a line this long (s): its window starts on the clip's first frame */
  speechSec?: number;
}

async function probeDuration(clip: Buffer): Promise<number> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-probe-"));
  try {
    const f = join(dir, "c.mp4");
    await writeFile(f, clip);
    const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]);
    return Number(stdout.trim()) || 0;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The whole editor pass: measure every clip against its keyframe, build the EDL, measure each window's
 * colour, then cut (colour match toward the hero + one grade). $0: ffmpeg only, no model, no LLM.
 * Parts 2 + 3: the cold-open flash, the end card and morph bridges come in through `structure`.
 */
export async function editFilm(planShots: EditShot[], opts: { size?: { width: number; height: number }; grade?: boolean; match?: boolean; structure?: Pick<EdlOptions, "coldOpen" | "endCard" | "overlays" | "switchFallback" | "bridgeMaxSec">;
  /** Part 5: runs on the EDL before the cut (the music bed + beat snapping); gets each shot's planned length, clip length and planned cutSec */
  beforeCut?: (edl: Edl, limits: Map<string, { plannedSec: number; clipSec: number; cutSec?: number }>) => Promise<Edl>;
  /** action motion item 5: the impact effects on each contact; default ACTION_FX=1 (off) */
  actionFx?: boolean;
  /** commercial edit grammar (grammar.ts): the ASL profile + payoff hold, and the voice lane's dialogue for J / L cuts */
  grammar?: { profile?: EditProfile; dialogue?: GrammarLine[] } } = {}): Promise<{ film: Buffer; edl: Edl; cardTextSkipped?: string; overlaySkipped?: string[]; photosensitivity?: PhotosensitivityRecord }> {
  // commercial edit grammar, length half: inserts 0.6-1.5 s, the ASL profile (no roles, no profile = the same shots)
  const lengths = grammarLengths(planShots, opts.grammar?.profile);
  const shots = lengths.shots;
  const measures = await Promise.all(shots.map((s) => measureClip(s.clip, s.keyframe, s.clipFlaggedDrift)));
  const grade = opts.grade ?? true, doMatch = opts.match ?? true;
  // bridge clips go after the shot clips (clip index = shots.length + k)
  const bridgeClips: Buffer[] = [];
  const bridges = new Map<string, { clip: number; sec: number }>();
  for (const [i, s] of shots.entries()) {
    if (!isBridged(s.transitionOut) || !s.bridgeAfter || !shots[i + 1]) continue;
    bridges.set(s.id, { clip: shots.length + bridgeClips.length, sec: await probeDuration(s.bridgeAfter) });
    bridgeClips.push(s.bridgeAfter);
  }
  let edl = buildEdl(
    shots.map((s, i) => ({ id: s.id, plannedSec: s.plannedSec, payoff: s.payoff, timePasses: s.timePasses, continues: s.continues, clipSec: measures[i]!.ssim.length / measures[i]!.fps, measure: measures[i]!,
      ...(s.cutSec !== undefined ? { cutSec: s.cutSec } : {}), ...(s.speed !== undefined ? { speed: s.speed } : {}), ...(s.silence ? { silence: true } : {}), ...(s.transitionOut ? { transitionOut: s.transitionOut } : {}), ...(s.wipe ? { wipe: s.wipe } : {}), ...(s.camera?.length ? { camera: s.camera } : {}),
      ...(s.contact ? { contact: s.contact } : {}), ...(s.beat ? { beat: s.beat } : {}), ...(s.intensity ? { intensity: s.intensity } : {}) })),
    { grade: grade ? "a7-v2" : "none", match: doMatch ? MATCH_STRENGTH_MAX : 0 },
    { ...opts.structure, ...(bridges.size ? { bridges } : {}) },
  );
  // lip-sync stream: a speaking shot starts on its clip's first frame (the line starts there) and covers the line
  const spoken = new Map(shots.flatMap((s) => (s.speechSec ? [[s.id, s.speechSec] as const] : [])));
  edl = holdSpeechWindows(edl, spoken, new Map(shots.map((s, i) => [s.id, measures[i]!.ssim.length / measures[i]!.fps] as const)));
  // commercial edit grammar, cut half: reaction cut-ins, J / L cuts on the voice lane, the payoff hold (roll edits)
  const gShots = shots.map((s, i) => ({ id: s.id, plannedSec: s.plannedSec, clipSec: measures[i]!.ssim.length / measures[i]!.fps, ...(s.cutSec !== undefined ? { cutSec: s.cutSec } : {}), ...(s.role ? { role: s.role } : {}), ...(s.camera?.length ? { camera: s.camera } : {}) }));
  if (lengths.changes.length) edl = { ...edl, grammar: { ...edl.grammar, lengths: lengths.changes } };
  edl = cutGrammar(edl, gShots, opts.grammar?.dialogue ?? []);
  if (opts.grammar?.profile) edl = payoffHold(edl, gShots);
  // a cut the grammar placed (a J / L / reaction cut, the payoff hold) is not moved again by beat snapping
  const locked = new Set([...(edl.grammar?.rolls ?? []).filter((r) => r.frames).map((r) => r.from), ...(edl.grammar?.payoffHoldSec ? [edl.entries[edl.entries.findIndex((e) => !e.kind && e.shotId === edl.look.heroShotId) - 1]?.shotId] : [])]);
  if (opts.beforeCut) edl = await opts.beforeCut(edl, new Map(shots.map((s, i) => { const e = edl.entries.find((x) => !x.kind && x.shotId === s.id); return [s.id, { plannedSec: s.plannedSec, clipSec: measures[i]!.ssim.length / measures[i]!.fps, ...(s.cutSec !== undefined ? { cutSec: s.cutSec } : locked.has(s.id) && e ? { cutSec: Math.round((e.outSec - e.inSec) * 1e4) / 1e4 } : {}) }]; })));
  // action motion: beat snapping may move the cuts; the contacts follow them (one dropped if its window no longer holds it)
  if (edl.contacts?.length) {
    const { contacts: _old, ...rest } = edl;
    const contacts = filmContacts(edl, edl.contacts);
    edl = contacts.length ? { ...rest, contacts } : rest;
  }
  // WORKFLOWS_PLAN §4h-4: with real footage in the film, every generated shot is graded toward the REAL clip (colour,
  // contrast), so the switch from reality is seamless; otherwise toward the hero shot
  const realIndex = shots.findIndex((s) => s.real);
  const heroIndex = realIndex >= 0 ? realIndex : shots.findIndex((s) => s.id === edl.look.heroShotId);
  const own = (i: number) => edl.entries.find((e) => e.shotId === shots[i]!.id && !e.kind)!;
  const stats = doMatch ? await Promise.all(shots.map((s, i) => windowLabStats(s.clip, own(i).inSec, Math.min(own(i).outSec, measures[i]!.ssim.length / measures[i]!.fps)))) : [];
  let cardTextSkipped: string | undefined;
  const overlaySkipped: string[] = [];
  const fx = (opts.actionFx ?? actionFxEnabled(process.env)) && !!edl.contacts?.length;
  const film = await cutFilm([...shots.map((s) => s.clip), ...bridgeClips], edl, {
    size: opts.size,
    hasAudio: [...shots.map((s) => s.hasAudio), ...bridgeClips.map(() => false)],
    grade,
    ...(doMatch ? { match: { stats, heroIndex } } : {}),
    cardText: (skipped) => { cardTextSkipped = skipped; },
    overlayText: (skipped) => { overlaySkipped.push(skipped); },
    ...(fx ? { impacts: true } : {}),
  });
  // item 5: the flashes are checked by ffmpeg's photosensitivity filter (read only; recorded, never fails the film)
  const photosensitivity = fx ? await checkPhotosensitivity(film, edl.contacts!.map((c) => c.filmSec)) : undefined;
  return { film, edl, ...(cardTextSkipped ? { cardTextSkipped } : {}), ...(overlaySkipped.length ? { overlaySkipped } : {}), ...(photosensitivity ? { photosensitivity } : {}) };
}
