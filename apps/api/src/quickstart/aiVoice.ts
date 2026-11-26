/**
 * GAPS_1126 #9 (TTS) and #5 (STT), the API half. Pure apart from the deps passed in: no env import, so it is tested
 * without a server, a database or the network.
 *
 * - #9: plan time sets `plan.aiVoice` (aiVoiceFor). Nothing paid runs at plan time. At approve, renderAiVoice speaks
 *   each line in its character's voice (Leftovers L2: every speaker of a shot, in order). The lines are laid as ONE
 *   continuous voice track (voiceTrack source "tts", plan.dialogue with per-line timings), so the voice lane, ducking
 *   and J / L / reaction cuts work as for a transcribed real track; each talking shot keeps a lip-sync slice
 *   (`spec.speech`, tts: true) of the on-screen speaker's lines (Kling default; wides, inserts and other speakers are
 *   voice-over). The ElevenLabs cap pauses: approve is refused with the reason, and no line is ever swapped to another
 *   voice or dropped silently.
 * - #5: at plan time, a voice track (world_a clip / M4 recording) is transcribed (Scribe, cached by content hash) into
 *   `plan.dialogue`: lines timed on the film timeline, a new line per speaker, on the shot they start in. Lip sync per
 *   talking shot (speechForShot "track") and the J / L and reaction cuts (grammar.ts) then work from real speech.
 *   Per-shot recordings (M3) get their words as `speech.text`. No key = no transcript (today's behaviour, noted).
 */
import { aiVoiceRendered, aiVoiceShots, aiVoiceTimeline, assignLines, linesFromWords, setShotSpeech, shotSpans, type AiVoice, type ShotList, type ShotSpeech } from "@frameloop/shared";
import type { SpeakInput, SpeakResult, SpeechCache, SpeechToTextProvider, SttWord } from "@frameloop/providers";
import type { Storage } from "@frameloop/db";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** What renderAiVoice needs from the TTS provider (CachedTextToSpeech over ElevenLabs, or the mock). */
export interface AiVoiceTts {
  readonly id: string;
  speak(input: SpeakInput): Promise<SpeakResult>;
  cloneVoice?(input: { name: string; sample: Buffer; mimeType: string; consentAt: string; ownerRef: string }): Promise<{ voiceId: string; cached?: boolean }>;
}

export interface AssetDb {
  userAsset: {
    findFirst(args: { where: { userId: string; storageKey: string } ; select: { id: true } }): Promise<{ id: string } | null>;
    findUnique(args: { where: { id: string }; select: { userId: true; storageKey: true; mimeType: true; consentAt: true; kind: true } }): Promise<{ userId: string; storageKey: string; mimeType: string; consentAt: Date | null; kind: string } | null>;
    create(args: { data: { userId: string; storageKey: string; mimeType: string; sizeBytes: number; status: string; kind: string; hasFace: boolean; description: string } ; select: { id: true } }): Promise<{ id: string }>;
  };
}

/** Object storage as a content-addressed cache (a missing key = undefined). */
export function storageCache(storage: Pick<Storage, "get" | "put" | "head">): SpeechCache {
  return {
    get: async (key) => ((await storage.head(key)) ? storage.get(key) : undefined),
    put: (key, bytes, contentType) => storage.put(key, bytes, contentType),
  };
}

export interface AiVoiceLineRecord { shotId: string; speakerId: string; voice: string; chars: number; costUsd: number; cached: boolean; lineSec: number; voiceOver: boolean; assetId: string; startSec?: number; endSec?: number }

/**
 * Lines not yet rendered: all of them, unless the plan's continuous "tts" voice track already holds exactly these lines
 * at today's places (aiVoiceRendered). A second approve renders nothing; a changed line re-renders (unchanged lines come
 * from the TTS cache at $0).
 */
export function pendingLines(plan: ShotList): AiVoice["lines"] {
  return aiVoiceRendered(plan) ? [] : (plan.aiVoice?.lines ?? []);
}

/** A rendered line's window in its audio: the first word's start - 0.05 s to the last word's end + 0.1 s (inside the audio). */
export function spokenWindow(words: SttWord[], durationSec: number): { inSec: number; outSec: number } {
  if (!words.length || !(durationSec > 0)) return { inSec: 0, outSec: Math.max(durationSec, 0.1) };
  const inSec = Math.max(0, words[0]!.startSec - 0.05);
  const outSec = Math.min(durationSec, words.at(-1)!.endSec + 0.1);
  return outSec > inSec ? { inSec: +inSec.toFixed(3), outSec: +outSec.toFixed(3) } : { inSec: 0, outSec: durationSec };
}

/** One rendered line's audio placed on the track: [inSec, outSec) of `audio` starts at `atSec`. */
export interface TrackPiece { audio: Buffer; mimeType: string; inSec: number; outSec: number; atSec: number }
/** Lays pieces on one silent track of `totalSec` (48 kHz mono 16-bit WAV). Injected in tests; ffmpeg by default. */
export type TrackLayer = (pieces: TrackPiece[], totalSec: number) => Promise<Buffer>;

/** The ffmpeg arguments for a track (pure): each piece trimmed to its words, delayed to its place, mixed unscaled. */
export function trackArgs(files: string[], pieces: Pick<TrackPiece, "inSec" | "outSec" | "atSec">[], totalSec: number, out: string): string[] {
  const parts = pieces.map((p, i) => {
    const ms = Math.max(0, Math.round(p.atSec * 1000));
    return `[${i}:a]atrim=start=${p.inSec.toFixed(3)}:end=${p.outSec.toFixed(3)},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=mono,adelay=${ms}|${ms}[p${i}]`;
  });
  const head = pieces.length > 1 ? `${pieces.map((_, i) => `[p${i}]`).join("")}amix=inputs=${pieces.length}:duration=longest:dropout_transition=0:normalize=0,` : "[p0]";
  const filter = `${parts.join(";")};${head}apad=whole_dur=${totalSec.toFixed(3)},atrim=end=${totalSec.toFixed(3)}[out]`;
  return ["-hide_banner", "-loglevel", "error", "-y", ...files.flatMap((f) => ["-i", f]), "-filter_complex", filter, "-map", "[out]", "-ac", "1", "-ar", "48000", "-c:a", "pcm_s16le", out];
}

/** The default layer: ffmpeg with an argument list (never a shell string). */
export const ffmpegTrack: TrackLayer = async (pieces, totalSec) => {
  if (!pieces.length) return silentWav(totalSec, 48000);
  const dir = await mkdtemp(join(tmpdir(), "tts-track-"));
  try {
    const files = await Promise.all(pieces.map(async (p, i) => {
      const f = join(dir, `l${i}.${p.mimeType === "audio/mpeg" ? "mp3" : p.mimeType.includes("wav") ? "wav" : "bin"}`);
      await writeFile(f, p.audio);
      return f;
    }));
    const out = join(dir, "track.wav");
    await run("ffmpeg", trackArgs(files, pieces, totalSec, out), { maxBuffer: 10 * 1024 * 1024 });
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
};

/**
 * Speak every line of plan.aiVoice (Leftovers L2: several speakers per shot, every line kept in order) and lay them as
 * ONE continuous voice track on the film timeline (voiceTrack source "tts"; plan.dialogue = the lines with their
 * timings and speaker), so the mixer's voice lane, ducking and the J / L / reaction cuts work as for a transcribed real
 * voice track. Each talking shot keeps its own lip-sync slice (spec.speech, tts): the window under the shot, cut from a
 * second track that holds only the lip-synced lines (the on-screen speaker's), so another speaker's words never move
 * this mouth; wides, inserts and off-screen speakers are voice-over. A clone is made only from the film owner's own
 * recording, and only with consent recorded. Each line's audio and both tracks are stored once per content as the
 * owner's audio assets (the worker's owner check passes as for an upload). Throws whatever the provider throws
 * (ElevenLabsPausedError = the cap); lines rendered before the throw stay in the TTS cache, so a retry costs nothing.
 */
export async function renderAiVoice(deps: { db: AssetDb; storage: Pick<Storage, "put" | "get">; tts: AiVoiceTts; layTrack?: TrackLayer }, plan: ShotList, owner: { userId: string }): Promise<{ plan: ShotList; record: AiVoiceLineRecord[] }> {
  const av = plan.aiVoice;
  if (!av || !pendingLines(plan).length) return { plan, record: [] };
  const voiceOf = new Map<string, string>();
  for (const v of av.voices) {
    if (v.kind === "stock" && v.voiceId) { voiceOf.set(v.characterId, v.voiceId); continue; }
    if (v.kind !== "clone") continue;
    if (!v.sampleAssetId || !v.consentAt) throw new Error("a cloned voice needs your own recording and your OK (consent) first");
    if (!deps.tts.cloneVoice) throw new Error(`${deps.tts.id} cannot clone voices`);
    const sample = await deps.db.userAsset.findUnique({ where: { id: v.sampleAssetId }, select: { userId: true, storageKey: true, mimeType: true, consentAt: true, kind: true } });
    if (!sample || sample.userId !== owner.userId) throw new Error("the voice sample is not your own upload: a voice is cloned only from your own recording");
    const bytes = await deps.storage.get(sample.storageKey);
    const c = await deps.tts.cloneVoice({ name: `owner-${owner.userId.slice(-8)}`, sample: bytes, mimeType: sample.mimeType, consentAt: v.consentAt, ownerRef: owner.userId.slice(-8) });
    voiceOf.set(v.characterId, c.voiceId);
  }
  const lines = av.lines.filter((l) => plan.shots.some((s) => s.id === l.shotId));
  const stored = async (bytes: Buffer, mimeType: string, description: string, prefix = ""): Promise<{ id: string; key: string }> => {
    const ext = mimeType === "audio/mpeg" ? "mp3" : mimeType.includes("wav") ? "wav" : "bin";
    const key = `tts/${owner.userId}/${prefix}${contentKey(bytes)}.${ext}`;
    let asset = await deps.db.userAsset.findFirst({ where: { userId: owner.userId, storageKey: key }, select: { id: true } });
    if (!asset) {
      await deps.storage.put(key, bytes, mimeType);
      asset = await deps.db.userAsset.create({ data: { userId: owner.userId, storageKey: key, mimeType, sizeBytes: bytes.length, status: "ready", kind: "audio", hasFace: false, description: description.slice(0, 300) }, select: { id: true } });
    }
    return { id: asset.id, key };
  };
  const spoken: { r: SpeakResult; win: { inSec: number; outSec: number }; assetId: string; voiceId: string }[] = [];
  for (const l of lines) {
    const voiceId = voiceOf.get(l.speakerId);
    if (!voiceId) throw new Error(`no voice for the speaker of shot ${l.shotId}`);
    // prosody across lines of the same speaker (previous / next line), as the API offers
    const same = lines.filter((x) => x.speakerId === l.speakerId);
    const j = same.indexOf(l);
    const r = await deps.tts.speak({ text: l.text, voiceId, ...(same[j - 1] ? { previousText: same[j - 1]!.text } : {}), ...(same[j + 1] ? { nextText: same[j + 1]!.text } : {}) });
    const asset = await stored(r.audio, r.mimeType, `AI voice (${deps.tts.id}, ${voiceId}): ${l.text.slice(0, 200)}`);
    spoken.push({ r, win: spokenWindow(r.words, r.durationSec), assetId: asset.id, voiceId });
  }
  const t = aiVoiceTimeline(plan, lines, spoken.map((x) => x.win.outSec - x.win.inSec));
  const totalSec = Math.max(...shotSpans(t.plan).map((s) => s.endSec), ...t.placed.map((p) => p.endSec));
  const pieces = (keep: (i: number) => boolean): TrackPiece[] => spoken.flatMap((x, i) => (keep(i) ? [{ audio: x.r.audio, mimeType: x.r.mimeType, inSec: x.win.inSec, outSec: x.win.outSec, atSec: t.placed[i]!.startSec }] : []));
  const lay = deps.layTrack ?? ffmpegTrack;
  const track = await stored(await lay(pieces(() => true), totalSec), "audio/wav", `AI voice track (${lines.length} line(s), ${totalSec.toFixed(1)} s)`, "track-");
  const lipped = new Set(t.placed.flatMap((p, i) => (p.voiceOver ? [] : [i])));
  const lip = lipped.size ? await stored(await lay(pieces((i) => lipped.has(i)), totalSec), "audio/wav", `AI voice, lip-synced lines only (${lipped.size})`, "lip-") : undefined;
  let out: ShotList = { ...t.plan, voiceTrack: { assetId: track.id, source: "tts", offsetSec: 0 }, dialogue: t.dialogue };
  const spans = new Map(shotSpans(out).map((s) => [s.id, s]));
  for (const shotId of new Set(lines.map((l) => l.shotId))) {
    const mine = t.placed.filter((p) => p.shotId === shotId);
    const lips = mine.filter((p) => !p.voiceOver);
    const span = spans.get(shotId)!;
    const speech: ShotSpeech = lips.length && lip
      // the lip-sync slice: from the shot's start (the clip's first frame) to the on-screen speaker's last word
      ? { assetId: lip.id, assetKey: lip.key, inSec: +span.startSec.toFixed(3), outSec: lips.at(-1)!.endSec, text: lips.map((p) => p.text).join(" ").slice(0, 500), speakerId: lips[0]!.speakerId, tts: true }
      : { assetId: track.id, assetKey: track.key, inSec: mine[0]!.startSec, outSec: mine.at(-1)!.endSec, text: mine.map((p) => p.text).join(" ").slice(0, 500), speakerId: mine[0]!.speakerId, tts: true, voiceOver: true };
    out = setShotSpeech(out, shotId, speech);
  }
  const record: AiVoiceLineRecord[] = lines.map((l, i) => {
    const x = spoken[i]!, p = t.placed[i]!;
    return { shotId: l.shotId, speakerId: l.speakerId, voice: x.voiceId, chars: l.text.length, costUsd: x.r.costUsd ?? 0, cached: !!x.r.cached, lineSec: +(x.win.outSec - x.win.inSec).toFixed(3), voiceOver: p.voiceOver, assetId: x.assetId, startSec: p.startSec, endSec: p.endSec };
  });
  return { plan: out, record };
}

const contentKey = (b: Buffer): string => createHash("sha256").update(b).digest("hex").slice(0, 40);

/**
 * #5: the voice track's words -> plan.dialogue (film timeline = recording time - offsetSec; words before the film
 * starts are dropped). A line on a real-footage shot is voice-over: the real clip already has the mouth in sync. Pure.
 */
export function dialogueFromWords(plan: ShotList, words: SttWord[]): ShotList["dialogue"] {
  const off = plan.voiceTrack?.offsetSec ?? 0;
  const timed = words.filter((w) => w.startSec - off >= 0).map((w) => ({ text: w.text, startSec: +(w.startSec - off).toFixed(3), endSec: +(w.endSec - off).toFixed(3), ...(w.speakerId ? { speaker: w.speakerId } : {}) }));
  const lines = linesFromWords(timed).slice(0, 60).map((l) => ({ ...l, text: l.text.slice(0, 500) }));
  if (!lines.length) return undefined;
  return assignLines(plan, lines).map((d) => (plan.shots.find((s) => s.id === d.shotId)?.spec?.realFootage ? { ...d, voiceOver: true } : d));
}

export interface TranscriptRecord { source: string; assetId: string; words: number; lines: number; durationSec: number; costUsd: number; cached: boolean }

/**
 * #5 at plan time: the voice track transcribed into plan.dialogue, and per-shot recordings' words into speech.text.
 * A failure is returned as a note (the plan goes on without timed lines, as today), never thrown.
 */
export async function transcribePlanVoice(deps: { db: Pick<AssetDb, "userAsset">; storage: Pick<Storage, "get">; stt: SpeechToTextProvider }, plan: ShotList, owner: { userId: string }): Promise<{ plan: ShotList; record: TranscriptRecord[]; note?: string }> {
  const record: TranscriptRecord[] = [];
  let out = plan;
  const mine = async (assetId: string) => {
    const a = await deps.db.userAsset.findUnique({ where: { id: assetId }, select: { userId: true, storageKey: true, mimeType: true, consentAt: true, kind: true } });
    return a && a.userId === owner.userId ? a : undefined;
  };
  try {
    const vt = plan.voiceTrack;
    if (vt && vt.source !== "tts" && !plan.dialogue?.length) {
      const a = await mine(vt.assetId);
      if (a) {
        const r = await deps.stt.transcribe({ audio: await deps.storage.get(a.storageKey), mimeType: a.mimeType });
        const dialogue = dialogueFromWords(out, r.words);
        if (dialogue?.length) out = { ...out, dialogue };
        record.push({ source: vt.source, assetId: vt.assetId, words: r.words.length, lines: dialogue?.length ?? 0, durationSec: r.durationSec, costUsd: r.costUsd ?? 0, cached: !!r.cached });
      }
    }
    for (const s of plan.shots) {
      const sp = s.spec?.speech as ShotSpeech | undefined;
      if (!sp || sp.tts || sp.text) continue;
      const a = await mine(sp.assetId);
      if (!a) continue;
      const r = await deps.stt.transcribe({ audio: await deps.storage.get(a.storageKey), mimeType: a.mimeType });
      const said = r.words.filter((w) => w.endSec > sp.inSec && w.startSec < sp.outSec).map((w) => w.text).join(" ").slice(0, 500);
      if (said) out = { ...out, shots: out.shots.map((x) => (x.id === s.id ? { ...x, spec: { ...x.spec!, speech: { ...sp, text: said } } } : x)) };
      record.push({ source: "per_shot", assetId: sp.assetId, words: r.words.length, lines: said ? 1 : 0, durationSec: r.durationSec, costUsd: r.costUsd ?? 0, cached: !!r.cached });
    }
    return { plan: out, record };
  } catch (err) {
    return { plan: out, record, note: `no transcript (${(err as Error).message.slice(0, 160)}): lines are not timed from your recording` };
  }
}

/** The TTS $ + lip sync $ of the AI-voiced talking shots, for the plan estimate (lip sync only when FAL_KEY is set). */
export function aiVoiceShotsLipSync(plan: ShotList, lipSyncUsd: (clipSec: number) => number): number {
  // one lip sync per talking shot (its on-screen speaker), however many lines the shot carries
  return aiVoiceShots(plan, plan.aiVoice).reduce((t, x) => {
    const s = plan.shots.find((y) => y.id === x.shotId);
    if (!s || (s.spec?.speech as ShotSpeech | undefined)?.tts) return t; // a rendered line is counted by lipSyncPlanUsd (spec.speech)
    return x.talking ? t + lipSyncUsd(Math.max(x.sec, 2)) : t;
  }, 0);
}

/** A silent mono 16-bit WAV of `sec` (the mock voice: real audio for ffmpeg, no vendor). */
export function silentWav(sec: number, rate = 16000): Buffer {
  const n = Math.max(1, Math.round(sec * rate));
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  return b;
}

/** The mock-mode voice: silence as long as the words take (0.4 s a word), evenly timed. $0, no network. */
export class MockAiVoice implements AiVoiceTts {
  readonly id = "mock:tts";
  readonly calls: SpeakInput[] = [];
  async speak(input: SpeakInput): Promise<SpeakResult> {
    this.calls.push(input);
    const tokens = input.text.split(/\s+/).filter(Boolean);
    const words = tokens.map((t, i) => ({ text: t, startSec: +(0.1 + i * 0.4).toFixed(3), endSec: +(0.1 + i * 0.4 + 0.35).toFixed(3) }));
    const durationSec = +(0.2 + tokens.length * 0.4).toFixed(3);
    return { audio: silentWav(durationSec), mimeType: "audio/wav", words, durationSec, costUsd: 0 };
  }
  async cloneVoice(): Promise<{ voiceId: string }> { return { voiceId: "MOCKCLONE01" }; }
}
