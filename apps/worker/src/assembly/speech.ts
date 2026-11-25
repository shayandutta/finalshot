/**
 * Lip-sync stream (Shayan 2026-11-26), the edit half: a speaking shot's clip was lip-synced to [inSec, outSec) of the
 * user's recording (generation/lipSyncStep.ts: the slice padded with silence to the clip, so clip time t <-> recording
 * time inSec + t). The cut keeps the line's start (the window starts at the clip's first frame), and the voice under
 * each speaking entry is exactly the recording at inSec + the entry's in/out: the mouth and the voice stay in sync
 * whatever the editor trims. The music + ambience duck under those ranges (the existing VO ducking). Pure, except
 * buildVoiceTrack (ffmpeg, $0).
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { entryStarts, FILM_FPS, type Edl } from "./edl";

const run = promisify(execFile);

export interface ShotLine { assetId: string; inSec: number; outSec: number }

/**
 * Speaking shots start on the clip's first frame (the line starts there): each such entry's window moves to inSec 0,
 * and grows to cover the whole line when it is shorter (never past the clip). Entries with a speed change are left
 * alone (a ramped talking shot cannot stay in sync). Pure.
 */
export function holdSpeechWindows(edl: Edl, lines: ReadonlyMap<string, number>, clipSec: ReadonlyMap<string, number>): Edl {
  if (!lines.size) return edl;
  let changed = false;
  const entries = edl.entries.map((e) => {
    const line = lines.get(e.shotId);
    if (e.kind || line === undefined || (e.speed ?? 1) !== 1) return e;
    const clip = clipSec.get(e.shotId) ?? e.outSec;
    const len = Math.min(clip, Math.max(e.outSec - e.inSec, line + 0.05));
    if (Math.abs(e.inSec) < 1e-6 && Math.abs(e.outSec - len) < 1e-6) return e;
    changed = true;
    return { ...e, inSec: 0, outSec: +len.toFixed(4), reason: `${e.reason}; held from the first frame for the spoken line (${line.toFixed(2)} s)`, ...(e.contactSec !== undefined && e.contactSec >= len ? { contactSec: undefined } : {}) };
  });
  return changed ? { ...edl, entries } : edl;
}

export interface VoicePlacement { shotId: string; assetId: string; filmSec: number; srcStartSec: number; srcEndSec: number }

/**
 * Where each speaking entry's voice goes on the film timeline: the recording from line.inSec + entry.inSec, as long as
 * the entry is on screen and the line lasts. Speed-changed entries and cold-open flashes get none. Pure.
 */
export function voicePlacements(edl: Edl, lines: ReadonlyMap<string, ShotLine>): VoicePlacement[] {
  const starts = entryStarts(edl);
  const out: VoicePlacement[] = [];
  for (const [i, e] of edl.entries.entries()) {
    const line = lines.get(e.shotId);
    if (e.kind || !line || (e.speed ?? 1) !== 1) continue;
    const src0 = line.inSec + e.inSec;
    const src1 = Math.min(line.inSec + e.outSec, line.outSec);
    if (src1 - src0 < 0.05) continue;
    out.push({ shotId: e.shotId, assetId: line.assetId, filmSec: +(starts[i]! / FILM_FPS).toFixed(4), srcStartSec: +src0.toFixed(4), srcEndSec: +src1.toFixed(4) });
  }
  return out;
}

/** The ducking ranges (film time) the voice placements cover. Pure. */
export function placementRanges(p: readonly VoicePlacement[]): { startSec: number; endSec: number }[] {
  return p.map((x) => ({ startSec: x.filmSec, endSec: +(x.filmSec + (x.srcEndSec - x.srcStartSec)).toFixed(4) }));
}

/** One voice track (48 kHz mono WAV, `totalSec` long): every placement's slice at its film time, silence elsewhere. */
export async function buildVoiceTrack(placements: readonly VoicePlacement[], audio: ReadonlyMap<string, Buffer>, totalSec: number): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-voicetrack-"));
  try {
    const used = placements.filter((p) => audio.has(p.assetId));
    const files = [...new Set(used.map((p) => p.assetId))];
    const args = ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-t", totalSec.toFixed(3), "-i", "anullsrc=r=48000:cl=mono"];
    for (const [k, id] of files.entries()) {
      const f = join(dir, `a${k}.bin`);
      await writeFile(f, audio.get(id)!);
      args.push("-i", f);
    }
    const filters: string[] = [];
    const labels = ["[0:a]"];
    for (const [k, p] of used.entries()) {
      const input = files.indexOf(p.assetId) + 1;
      const ms = Math.round(p.filmSec * 1000);
      filters.push(`[${input}:a]aformat=sample_rates=48000:channel_layouts=mono,atrim=start=${p.srcStartSec.toFixed(4)}:end=${p.srcEndSec.toFixed(4)},asetpts=PTS-STARTPTS,adelay=${ms}:all=1[v${k}]`);
      labels.push(`[v${k}]`);
    }
    filters.push(`${labels.join("")}amix=inputs=${labels.length}:duration=first:dropout_transition=0:normalize=0,atrim=end=${totalSec.toFixed(4)}[out]`);
    const out = join(dir, "voice.wav");
    await run("ffmpeg", [...args, "-filter_complex", filters.join(";"), "-map", "[out]", "-ac", "1", "-ar", "48000", "-c:a", "pcm_s16le", out]);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
