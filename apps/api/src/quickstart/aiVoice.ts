/**
 * GAPS_1126 #9 (TTS) and #5 (STT), the API half. Pure apart from the deps passed in: no env import, so it is tested
 * without a server, a database or the network.
 *
 * - #9: plan time sets `plan.aiVoice` (aiVoiceFor). Nothing paid runs at plan time. At approve, renderAiVoice speaks
 *   each line in its character's voice. The audio is stored as the film owner's own audio asset, and the line becomes
 *   the shot's own recording (`spec.speech`, tts: true), trimmed to the spoken words by the TTS word timings. From
 *   there lip sync (Kling default; only on talking shots, the rest is voice-over), the voice placements and the mixer
 *   run exactly as with the user's per-shot recordings (M3). The ElevenLabs cap pauses: approve is refused with the
 *   reason, and no line is ever swapped to another voice or dropped silently.
 * - #5: at plan time, a voice track (world_a clip / M4 recording) is transcribed (Scribe, cached by content hash) into
 *   `plan.dialogue`: lines timed on the film timeline, a new line per speaker, on the shot they start in. Lip sync per
 *   talking shot (speechForShot "track") and the J / L and reaction cuts (grammar.ts) then work from real speech.
 *   Per-shot recordings (M3) get their words as `speech.text`. No key = no transcript (today's behaviour, noted).
 */
import { assignLines, isTalkingShot, linesFromWords, setShotSpeech, speakingShotSec, type AiVoice, type ShotList, type ShotSpeech } from "@frameloop/shared";
import type { SpeakInput, SpeakResult, SpeechCache, SpeechToTextProvider, SttWord } from "@frameloop/providers";
import type { Storage } from "@frameloop/db";
import { createHash } from "node:crypto";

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

export interface AiVoiceLineRecord { shotId: string; speakerId: string; voice: string; chars: number; costUsd: number; cached: boolean; lineSec: number; voiceOver: boolean; assetId: string }

/** Lines not yet rendered: a shot already carrying this exact line in an AI voice is done (a second approve renders nothing). */
export function pendingLines(plan: ShotList): AiVoice["lines"] {
  return (plan.aiVoice?.lines ?? []).filter((l) => { const sp = plan.shots.find((s) => s.id === l.shotId)?.spec?.speech as ShotSpeech | undefined; return !(sp?.tts && sp.text === l.text); });
}

/** A rendered line's window in its audio: the first word's start - 0.05 s to the last word's end + 0.1 s (inside the audio). */
export function spokenWindow(words: SttWord[], durationSec: number): { inSec: number; outSec: number } {
  if (!words.length || !(durationSec > 0)) return { inSec: 0, outSec: Math.max(durationSec, 0.1) };
  const inSec = Math.max(0, words[0]!.startSec - 0.05);
  const outSec = Math.min(durationSec, words.at(-1)!.endSec + 0.1);
  return outSec > inSec ? { inSec: +inSec.toFixed(3), outSec: +outSec.toFixed(3) } : { inSec: 0, outSec: durationSec };
}

/**
 * Speak every pending line of plan.aiVoice. A clone is made only from the film owner's own recording, and only with
 * consent recorded (both on the inputs and the asset). Each line's audio is stored once per content
 * (tts/<owner>/<hash>.mp3) as the owner's audio asset, so the worker's owner check passes as for an upload.
 * Throws whatever the provider throws (ElevenLabsPausedError = the cap). Lines rendered before the throw stay in the
 * cache, so a retry costs nothing for them.
 */
export async function renderAiVoice(deps: { db: AssetDb; storage: Pick<Storage, "put" | "get">; tts: AiVoiceTts }, plan: ShotList, owner: { userId: string }): Promise<{ plan: ShotList; record: AiVoiceLineRecord[] }> {
  const av = plan.aiVoice;
  if (!av) return { plan, record: [] };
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
  let out = plan;
  const record: AiVoiceLineRecord[] = [];
  const pending = pendingLines(plan);
  for (const l of pending) {
    const voiceId = voiceOf.get(l.speakerId);
    if (!voiceId) throw new Error(`no voice for the speaker of shot ${l.shotId}`);
    // prosody across lines of the same speaker (previous / next line), as the API offers
    const same = pending.filter((x) => x.speakerId === l.speakerId);
    const k = same.indexOf(l);
    const r = await deps.tts.speak({ text: l.text, voiceId, ...(same[k - 1] ? { previousText: same[k - 1]!.text } : {}), ...(same[k + 1] ? { nextText: same[k + 1]!.text } : {}) });
    const ext = r.mimeType === "audio/mpeg" ? "mp3" : r.mimeType.includes("wav") ? "wav" : "bin";
    const key = `tts/${owner.userId}/${contentKey(r.audio)}.${ext}`;
    let asset = await deps.db.userAsset.findFirst({ where: { userId: owner.userId, storageKey: key }, select: { id: true } });
    if (!asset) {
      await deps.storage.put(key, r.audio, r.mimeType);
      asset = await deps.db.userAsset.create({ data: { userId: owner.userId, storageKey: key, mimeType: r.mimeType, sizeBytes: r.audio.length, status: "ready", kind: "audio", hasFace: false, description: `AI voice (${deps.tts.id}, ${voiceId}): ${l.text.slice(0, 200)}` }, select: { id: true } });
    }
    const shot = out.shots.find((s) => s.id === l.shotId);
    if (!shot) continue;
    let talking = false;
    try { talking = isTalkingShot(out, shot); } catch { talking = false; }
    const win = spokenWindow(r.words, r.durationSec);
    const speech: ShotSpeech = { assetId: asset.id, assetKey: key, inSec: win.inSec, outSec: win.outSec, text: l.text, speakerId: l.speakerId, tts: true, ...(talking ? {} : { voiceOver: true }) };
    out = setShotSpeech(out, l.shotId, speech);
    record.push({ shotId: l.shotId, speakerId: l.speakerId, voice: voiceId, chars: l.text.length, costUsd: r.costUsd ?? 0, cached: !!r.cached, lineSec: +(win.outSec - win.inSec).toFixed(3), voiceOver: !talking, assetId: asset.id });
  }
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
  return (plan.aiVoice?.lines ?? []).reduce((t, l) => {
    const s = plan.shots.find((x) => x.id === l.shotId);
    if (!s || (s.spec?.speech as ShotSpeech | undefined)?.tts) return t; // a rendered line is counted by lipSyncPlanUsd (spec.speech)
    let talking = false;
    try { talking = isTalkingShot(plan, s); } catch { talking = false; }
    return talking ? t + lipSyncUsd(Math.max(s.durationSec, speakingShotSec(l.text.split(/\s+/).length / 2.5), 2)) : t;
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
