/**
 * GAPS_1126 #9 / #5 (Shayan 2026-11-26: TTS = ElevenLabs): the AI voice for script-only films (input mode M5, or inputs
 * naming a stock / cloned voice) and the speech-to-text pricing. Pure: which lines are spoken in which shot by whom, the
 * voice per character, the availability rule (ELEVENLABS_API_KEY) and the prices (docs/research/ELEVENLABS.md, read
 * 2026-11-26: TTS $0.08 per 1K characters on v2 / v3 / v4, $0.04 on flash / turbo; Scribe $0.20 per hour of audio).
 *
 * The rendered lines become each speaking shot's own recording (spec.speech, the M3 path): lip sync (Kling default),
 * the voice placements and the mixer then work exactly as with the user's own per-shot recordings.
 */
import { resolveVoiceSource, type FilmInputs } from "../inputs/filmInputs";
import type { ShotList } from "../shotList";
import { isTalkingShot } from "./dialogue";
import { speakingShotSec } from "./speech";
import type { AiVoice } from "./aiVoiceSchema";

export { AiVoiceSchema, type AiVoice } from "./aiVoiceSchema";

/** $ per 1K characters sent (ElevenLabs API pricing page, 2026-11-26). Unknown model ids are priced at the higher rate. */
export const ELEVENLABS_TTS_USD_PER_KCHAR: Record<string, number> = {
  eleven_v4: 0.08, eleven_v3: 0.08, eleven_multilingual_v2: 0.08,
  eleven_v4_turbo: 0.04, eleven_v3_conversational: 0.04, eleven_flash_v2_5: 0.04, eleven_flash_v2: 0.04, eleven_turbo_v2_5: 0.04,
};
export const ELEVENLABS_DEFAULT_TTS_MODEL = "eleven_multilingual_v2";
export const ELEVENLABS_DEFAULT_STT_MODEL = "scribe_v2";
/** Scribe batch: $0.20 per hour of audio (all plans). */
export const ELEVENLABS_STT_USD_PER_HOUR = 0.2;
/** The spend cap's default (ELEVENLABS_MAX_USD) when the env sets none. */
export const ELEVENLABS_DEFAULT_MAX_USD = 5;

const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
export function ttsUsd(chars: number, model = ELEVENLABS_DEFAULT_TTS_MODEL): number {
  return r6((Math.max(0, chars) / 1000) * (ELEVENLABS_TTS_USD_PER_KCHAR[model] ?? 0.08));
}
export function sttUsd(audioSec: number): number {
  return r6((Math.max(0, audioSec) / 3600) * ELEVENLABS_STT_USD_PER_HOUR);
}

/**
 * Stock voices (ElevenLabs "default" voices; the ids appear on official API pages, see ELEVENLABS.md §7). The vendor
 * retires its default voices on 2026-12-31: ELEVENLABS_VOICES ("female=<id>,<id>;male=<id>") replaces this map with
 * voices saved to the account's own library. Which of the two ids sounds male / female is UNVERIFIED (Rachel by name).
 */
export const DEFAULT_ELEVENLABS_VOICES = { female: ["21m00Tcm4TlvDq8ikWAM"], male: ["JBFqnCBsd6RMkjVDRZzb"] } as const;
export type StockVoices = { female: readonly string[]; male: readonly string[] };

/** ELEVENLABS_VOICES -> the stock map ("female=a,b;male=c"); anything unreadable = the defaults. */
export function stockVoicesFrom(raw: string | undefined): StockVoices {
  if (!raw?.trim()) return DEFAULT_ELEVENLABS_VOICES;
  const out: { female: string[]; male: string[] } = { female: [], male: [] };
  for (const part of raw.split(";")) {
    const [k, v] = part.split("=");
    const key = k?.trim().toLowerCase();
    if ((key === "female" || key === "male") && v) out[key].push(...v.split(",").map((x) => x.trim()).filter((x) => /^[A-Za-z0-9_-]{6,80}$/.test(x)));
  }
  return out.female.length || out.male.length ? { female: out.female.length ? out.female : out.male, male: out.male.length ? out.male : out.female } : DEFAULT_ELEVENLABS_VOICES;
}

export interface AiVoiceEnv { PROVIDER_MODE?: string; ELEVENLABS_API_KEY?: string }

/** Why the AI voice cannot run here, or null. Mock mode uses the fake voice (always available). Pure. */
export function aiVoiceUnavailable(e: AiVoiceEnv): string | null {
  if (e.PROVIDER_MODE === "mock") return null;
  return e.ELEVENLABS_API_KEY ? null : "needs ELEVENLABS_API_KEY";
}
/** Speech-to-text has the same key; absent = no word timings from a recording (today's behaviour). */
export const speechToTextUnavailable = aiVoiceUnavailable;

/**
 * The film's voice is an AI voice: the session has `inputs`, no real voice (video / recording) wins the voice-source
 * priority, and there are words to speak. Films without `inputs` never get one (unchanged).
 */
export function wantsAiVoice(inputs: FilmInputs | undefined): boolean {
  if (!inputs) return false;
  const src = resolveVoiceSource(inputs);
  return (src.kind === "stock" || src.kind === "clone") && !!inputs.script?.trim();
}
/** The user picked a voice explicitly (a stock voice id or their own clone): refused when it cannot run, never dropped. */
export function pickedAiVoice(inputs: FilmInputs | undefined): boolean {
  return !!inputs?.voice && wantsAiVoice(inputs);
}

type PlanLines = Pick<ShotList, "shots" | "characters"> & Partial<Pick<ShotList, "creative" | "references">>;

const QUOTE = /["“”]([^"“”]{1,500})["“”]/g;

/** The character a name refers to (whole first name or full name, case-insensitive). */
function characterNamed(plan: Pick<ShotList, "characters">, name: string): string | undefined {
  const n = name.trim().toLowerCase();
  if (!n) return undefined;
  return plan.characters.find((c) => c.name.toLowerCase() === n || c.name.toLowerCase().split(/\s+/)[0] === n)?.id;
}

/** The last character named in `before` (the speaker of a quote that follows). */
function lastNamed(plan: Pick<ShotList, "characters">, before: string, among: string[]): string | undefined {
  let best: { id: string; at: number } | undefined;
  for (const c of plan.characters) {
    if (!among.includes(c.id)) continue;
    for (const n of new Set([c.name, c.name.split(/\s+/)[0]!])) {
      const at = before.toLowerCase().lastIndexOf(n.toLowerCase());
      if (at >= 0 && (!best || at > best.at)) best = { id: c.id, at };
    }
  }
  return best?.id;
}

/** The spoken words in one shot's script text: `NAME: words` lines and quoted speech, with their speaker. Pure. */
export function linesInScript(plan: Pick<ShotList, "characters">, text: string, people: string[]): { speakerId?: string; text: string }[] {
  const out: { speakerId?: string; text: string }[] = [];
  for (const raw of text.split(/\n/)) {
    const line = raw.trim();
    const cue = /^([A-Z][A-Za-z'-]{0,30}(?:\s+[A-Z][A-Za-z'-]{0,30})?)\s*(?:\([^)]*\))?\s*:\s*(.+)$/.exec(line);
    const cued = cue ? characterNamed(plan, cue[1]!) : undefined;
    if (cue && cued) { out.push({ speakerId: cued, text: cue[2]!.replace(/^["“]|["”]$/g, "").trim() }); continue; }
    for (const m of line.matchAll(QUOTE)) {
      const said = m[1]!.trim();
      if (!/[A-Za-z]/.test(said) || said.split(/\s+/).length < 1) continue;
      out.push({ ...(lastNamed(plan, line.slice(0, m.index), people) ? { speakerId: lastNamed(plan, line.slice(0, m.index), people)! } : {}), text: said });
    }
  }
  return out.filter((l) => l.text);
}

/**
 * The lines the AI voice speaks: per shot (in order), the quoted / cued speech of its script text; else the creative's
 * dialogue lines (ads), each on the next shot after the previous line that shows its speaker. One speaker per shot:
 * a second speaker's words in the same shot are skipped (recorded). A shot without a person speaks nothing. Pure.
 */
export function spokenLines(plan: PlanLines): { lines: AiVoice["lines"]; skipped: string[] } {
  const shots = [...plan.shots].sort((a, b) => a.order - b.order);
  const lines: AiVoice["lines"] = [];
  const skipped: string[] = [];
  for (const s of shots) {
    if (!s.scriptText) continue;
    const found = linesInScript(plan, s.scriptText, s.characterIds);
    if (!found.length) continue;
    if (!s.characterIds.length) { skipped.push(`shot ${s.id}: "${found[0]!.text.slice(0, 40)}" has nobody in the shot to say it`); continue; }
    const speaker = found[0]!.speakerId && s.characterIds.includes(found[0]!.speakerId) ? found[0]!.speakerId : s.characterIds[0]!;
    const mine = found.filter((l) => (l.speakerId ?? speaker) === speaker);
    for (const l of found) if ((l.speakerId ?? speaker) !== speaker) skipped.push(`shot ${s.id}: a second speaker's line "${l.text.slice(0, 40)}" (one voice per shot)`);
    lines.push({ shotId: s.id, speakerId: speaker, text: mine.map((l) => l.text).join(" ").slice(0, 500) });
  }
  if (lines.length || !plan.creative?.lines?.length) return { lines, skipped };
  let after = -1;
  for (const l of plan.creative.lines) {
    const who = characterNamed(plan, l.speaker);
    const k = shots.findIndex((s, i) => i > after && !lines.some((x) => x.shotId === s.id) && (who ? s.characterIds.includes(who) : s.characterIds.length > 0));
    if (k < 0) { skipped.push(`"${l.text.slice(0, 40)}" (${l.speaker}): no later shot shows the speaker`); continue; }
    after = k;
    lines.push({ shotId: shots[k]!.id, speakerId: who ?? shots[k]!.characterIds[0]!, text: l.text });
  }
  return { lines, skipped };
}

const FEMALE = /\b(woman|women|girl|she|her|female|lady|mother|mom|grandmother|sister|daughter|wife|queen)\b/i;
const MALE = /\b(man|men|boy|he|his|him|male|guy|father|dad|grandfather|brother|son|husband|king)\b/i;

/**
 * The voice per speaking character: the user's own consented clone (inputs.voice clone) for the person their photos
 * show (the first character reference, else the first speaker); the picked stock voice for them otherwise; everyone
 * else a stock voice by the words of their description (female / male; unclear = female list), never two speakers on
 * the same voice while the list has another. Pure.
 */
export function voicesFor(plan: PlanLines, inputs: FilmInputs | undefined, lines: AiVoice["lines"], stock: StockVoices = DEFAULT_ELEVENLABS_VOICES): AiVoice["voices"] {
  const speakers = [...new Set(lines.map((l) => l.speakerId))];
  const own = plan.references?.find((r) => r.role === "character" && r.targetId && speakers.includes(r.targetId))?.targetId ?? speakers[0];
  const used = new Set<string>();
  return speakers.map((id) => {
    if (id === own && inputs?.voice?.kind === "clone") return { characterId: id, kind: "clone" as const, sampleAssetId: inputs.voice.sampleAssetId, consentAt: inputs.voice.consentAt };
    if (id === own && inputs?.voice?.kind === "stock" && !inputs.voice.voiceId.startsWith("stock:")) { used.add(inputs.voice.voiceId); return { characterId: id, kind: "stock" as const, voiceId: inputs.voice.voiceId }; }
    const c = plan.characters.find((x) => x.id === id);
    const words = `${c?.name ?? ""} ${c?.description ?? ""}`;
    const list = FEMALE.test(words) && !MALE.test(words) ? stock.female : MALE.test(words) && !FEMALE.test(words) ? stock.male : stock.female;
    const voiceId = list.find((v) => !used.has(v)) ?? list[0]!;
    used.add(voiceId);
    return { characterId: id, kind: "stock" as const, voiceId };
  });
}

/** The plan's AI voice (lines + voices), or undefined when nothing is spoken. Pure. */
export function aiVoiceFor(plan: PlanLines, inputs: FilmInputs | undefined, stock?: StockVoices): AiVoice | undefined {
  if (!wantsAiVoice(inputs)) return undefined;
  const { lines, skipped } = spokenLines(plan);
  if (!lines.length) return undefined;
  return { provider: "elevenlabs", voices: voicesFor(plan, inputs, lines, stock), lines, ...(skipped.length ? { skipped: skipped.slice(0, 20) } : {}) };
}

/** Characters the AI voice will be sent for (the estimate: the text of every line once). */
export function aiVoiceChars(v: AiVoice | undefined): number {
  return (v?.lines ?? []).reduce((t, l) => t + l.text.length, 0);
}
/** The TTS $ of a plan's AI voice (every line rendered once; a cached line costs nothing, so this errs high). */
export function aiVoiceUsd(v: AiVoice | undefined, model = ELEVENLABS_DEFAULT_TTS_MODEL): number {
  return ttsUsd(aiVoiceChars(v), model);
}

/** People speak about 2.5 words a second (creative.ts WORDS_PER_SEC); the shot a line needs before it is rendered. */
export function estimatedLineSec(text: string): number {
  return Math.max(0.6, text.split(/\s+/).filter(Boolean).length / 2.5);
}

/** The shots the AI voice speaks in that can carry lip sync (talking shots), with their planned length after the line. */
export function aiVoiceShots(plan: Pick<ShotList, "shots" | "characters"> & Partial<ShotList>, v: AiVoice | undefined): { shotId: string; sec: number; talking: boolean }[] {
  return (v?.lines ?? []).flatMap((l) => {
    const shot = plan.shots.find((s) => s.id === l.shotId);
    if (!shot) return [];
    let talking = false;
    try { talking = isTalkingShot(plan as Parameters<typeof isTalkingShot>[0], shot); } catch { talking = false; }
    return [{ shotId: l.shotId, sec: Math.max(shot.durationSec, speakingShotSec(estimatedLineSec(l.text))), talking }];
  });
}
