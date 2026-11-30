/**
 * WORKFLOWS_PLAN §4e-2 (Phase 6b): the lip-sync pass on talking shots. Each talking shot's clip is generated SILENT; this
 * cuts the voice track's slice under that shot (ffmpeg, $0) and hands clip + slice to a LipSyncProvider (a vendor after
 * a licence check and the owner's yes; today only FakeLipSync). The identity re-check after sync is the keyframe gate's job
 * (lip-sync models can drift the face). Wiring into the render jobs comes with the first vendor (Phase 7).
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LipSyncProvider } from "@frameloop/providers";
import { lipSyncSegments, type DialogueLine } from "@frameloop/shared";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/** The slice [startSec, endSec) of the voice track as 48 kHz mono WAV (what lip-sync vendors take). */
export async function voiceSlice(voice: Buffer, startSec: number, endSec: number): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-voice-"));
  try {
    const src = join(dir, "voice.bin"), out = join(dir, "slice.wav");
    await writeFile(src, voice);
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", src, "-ss", startSec.toFixed(4), "-t", Math.max(0.05, endSec - startSec).toFixed(4), "-ac", "1", "-ar", "48000", "-c:a", "pcm_s16le", out]);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export interface LipSyncResult { shotId: string; synced: boolean; reason: string; costUsd?: number }

/**
 * Sync every talking shot of the plan: clips by plan shot id; returns the new clips (unsynced shots keep theirs) and a
 * record per shot. A shot longer than the vendor's max source, or a provider error, keeps its silent clip (voice-over),
 * never fails the film.
 */
export async function lipSyncShots(provider: LipSyncProvider, plan: { shots: { id: string; order: number; durationSec: number; spec?: { cutSec?: number } }[]; dialogue?: DialogueLine[] }, clips: Map<string, Buffer>, voice: Buffer): Promise<{ clips: Map<string, Buffer>; record: LipSyncResult[] }> {
  const out = new Map(clips);
  const record: LipSyncResult[] = [];
  for (const seg of lipSyncSegments(plan as Parameters<typeof lipSyncSegments>[0])) {
    const clip = clips.get(seg.shotId);
    const len = seg.endSec - seg.startSec;
    if (!clip) { record.push({ shotId: seg.shotId, synced: false, reason: "no clip for this shot" }); continue; }
    if (len > provider.capabilities.maxSourceSec) { record.push({ shotId: seg.shotId, synced: false, reason: `${len.toFixed(1)} s is longer than ${provider.id}'s ${provider.capabilities.maxSourceSec} s: kept as voice-over` }); continue; }
    try {
      const audio = await voiceSlice(voice, seg.startSec, seg.endSec);
      const r = await provider.sync({ video: clip, audio, mismatch: provider.capabilities.mismatch.includes("cut_off") ? "cut_off" : provider.capabilities.mismatch[0] });
      out.set(seg.shotId, r.video);
      record.push({ shotId: seg.shotId, synced: true, reason: `synced ${seg.lines.length} line(s), ${len.toFixed(1)} s`, ...(r.costUsd !== undefined ? { costUsd: r.costUsd } : {}) });
    } catch (err) {
      record.push({ shotId: seg.shotId, synced: false, reason: `lip sync failed (${(err as Error).message.slice(0, 120)}): kept as voice-over` });
    }
  }
  return { clips: out, record };
}
