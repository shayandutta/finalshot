/**
 * WORKFLOWS_PLAN §4e-2 (Phase 6b): the person talks, and the voice stays theirs across the switch. ONE continuous voice
 * track, recorded once, owned by the edit; video is synced to the audio, never the other way round.
 * `dialogue` is the transcript timed from the voice track (speech-to-text word timestamps), one line per sentence, each
 * on the shot it starts in. Talking shots show the mouth (lip sync); wides and inserts carry the line as voice-over.
 * Set by code, never by the shot-list LLM. All pure.
 */
import { z } from "zod";
import { resolveSpec } from "../shotSpec";
import type { Shot, ShotList } from "../shotList";

export const DialogueLineSchema = z.object({
  /** the shot the line starts in (lines may run across the cut into the next one, the switch included) */
  shotId: z.string().min(1).max(40),
  text: z.string().min(1).max(500),
  /** on the film timeline (the voice track is laid from 0) */
  startSec: z.number().min(0),
  endSec: z.number().min(0),
  /** carried as voice-over: no lip sync on this line (a wide, an insert, a face turned away) */
  voiceOver: z.boolean().optional(),
  /** §4g-5: the expression the line is said with, from the real clip ("smiling, eyebrows raised"); Phase 6c */
  expression: z.string().max(120).optional(),
  /** gap #5: who speaks, from the speech-to-text diarization ("speaker_0"); the edit grammar's J / L cuts read it */
  speaker: z.string().max(40).optional(),
});
export type DialogueLine = z.infer<typeof DialogueLineSchema>;
export const DialogueSchema = z.array(DialogueLineSchema).max(60);

/** A word with its timing on the voice track (speech-to-text output). */
export interface TimedWord { text: string; startSec: number; endSec: number; speaker?: string }

/** A pause this long between words starts a new line, even without punctuation. */
export const LINE_PAUSE_SEC = 0.6;
/** No talking shot (lip-synced) shorter than this: the mouth needs time to read as speech (§4e-2). */
export const MIN_TALKING_SHOT_SEC = 1.2;
/** No lip sync on a face smaller than this share of the frame height (proxy: the shot size). */
export const MIN_LIPSYNC_FACE_SHARE = 0.15;
/** Shot sizes whose face is at least MIN_LIPSYNC_FACE_SHARE of the frame (medium = waist up: the face ~15-20%). */
export const TALKING_SIZES = new Set(["medium", "close", "extreme_close"]);

/** Words -> lines: a new line after a sentence end (. ! ?), a pause of LINE_PAUSE_SEC or (diarized words) a new speaker. */
export function linesFromWords(words: TimedWord[]): { text: string; startSec: number; endSec: number; speaker?: string }[] {
  const out: { text: string; startSec: number; endSec: number; speaker?: string }[] = [];
  let cur: TimedWord[] = [];
  const flush = () => { if (cur.length) out.push({ text: cur.map((w) => w.text).join(" ").replace(/\s+([,.!?;:])/g, "$1"), startSec: cur[0]!.startSec, endSec: cur.at(-1)!.endSec, ...(cur[0]!.speaker ? { speaker: cur[0]!.speaker } : {}) }); cur = []; };
  for (const [i, w] of words.entries()) {
    if (cur.length && (w.startSec - words[i - 1]!.endSec >= LINE_PAUSE_SEC || (w.speaker !== undefined && cur[0]!.speaker !== undefined && w.speaker !== cur[0]!.speaker))) flush();
    cur.push(w);
    if (/[.!?]["')\]]?$/.test(w.text)) flush();
  }
  flush();
  return out;
}

/** Each shot's span on the film timeline (cutSec when shorter than the clip), in order. */
export function shotSpans(list: Pick<ShotList, "shots">): { id: string; startSec: number; endSec: number }[] {
  let t = 0;
  return [...list.shots].sort((a, b) => a.order - b.order).map((s) => { const d = s.spec?.cutSec ?? s.durationSec; const span = { id: s.id, startSec: t, endSec: t + d }; t += d; return span; });
}

/** A talking shot: the mouth is readable (a medium or closer size, the face not turned away, not small in the frame). */
export function isTalkingShot(list: Parameters<typeof resolveSpec>[0], shot: Shot): boolean {
  if (!shot.characterIds.length) return false;
  const r = resolveSpec(list, shot);
  return TALKING_SIZES.has(r.size) && r.facing !== "away" && r.subjectMaxPct === undefined; // subjectMaxPct set = "small in the frame"
}

/** Lines -> dialogue: each on the shot it starts in; voice-over where that shot cannot carry lip sync. */
export function assignLines(list: Pick<ShotList, "shots"> & Parameters<typeof resolveSpec>[0], lines: { text: string; startSec: number; endSec: number; speaker?: string }[]): DialogueLine[] {
  const spans = shotSpans(list);
  return lines.map((l) => {
    const span = spans.find((s) => l.startSec >= s.startSec - 1e-6 && l.startSec < s.endSec) ?? spans.at(-1)!;
    const shot = list.shots.find((s) => s.id === span.id)!;
    return { shotId: span.id, text: l.text, startSec: l.startSec, endSec: l.endSec, ...(l.speaker ? { speaker: l.speaker } : {}), ...(isTalkingShot(list, shot) ? {} : { voiceOver: true }) };
  });
}

/**
 * §4e-2 plan checks (the transition film runs them when the plan has dialogue): every line is on a shot of the plan;
 * a line marked for lip sync is on a talking shot (else voice-over); no lip-synced shot shorter than 1.2 s (once code has
 * set the lengths); the lines do not overlap and run forward.
 */
export function checkDialogue(list: Pick<ShotList, "shots"> & { dialogue?: DialogueLine[] } & Parameters<typeof resolveSpec>[0], opts: { durations?: boolean } = {}): string[] {
  const lines = list.dialogue ?? [];
  if (!lines.length) return [];
  const errors: string[] = [];
  const ids = new Set(list.shots.map((s) => s.id));
  for (const [i, l] of lines.entries()) {
    if (!ids.has(l.shotId)) { errors.push(`dialogue line ${i + 1} ("${l.text.slice(0, 30)}") is on shot "${l.shotId}", which is not in the plan`); continue; }
    if (l.endSec <= l.startSec) errors.push(`dialogue line ${i + 1} ends before it starts (${l.startSec}-${l.endSec} s)`);
    if (i > 0 && l.startSec < lines[i - 1]!.endSec - 1e-6) errors.push(`dialogue lines ${i} and ${i + 1} overlap: one voice, one line at a time`);
    const shot = list.shots.find((s) => s.id === l.shotId)!;
    if (!l.voiceOver && !isTalkingShot(list, shot)) errors.push(`shot ${shot.id} carries the line "${l.text.slice(0, 40)}" with lip sync but the mouth is not readable there: make it a medium or close shot facing the camera side, or the line is voice-over`);
  }
  if (opts.durations !== false) {
    const talking = new Set(lines.filter((l) => !l.voiceOver).map((l) => l.shotId));
    for (const s of list.shots) {
      if (!talking.has(s.id)) continue;
      const d = s.spec?.cutSec ?? s.durationSec;
      if (d < MIN_TALKING_SHOT_SEC) errors.push(`shot ${s.id} is lip-synced but only ${d} s on screen; a talking shot runs at least ${MIN_TALKING_SHOT_SEC} s`);
    }
  }
  return errors;
}

/**
 * The lip-sync jobs of a cut: per talking shot, the slice of the voice track under it (on the film timeline), so the
 * provider syncs exactly the words heard over that shot. Voice-over lines get none. Pure.
 */
export function lipSyncSegments(list: Pick<ShotList, "shots"> & { dialogue?: DialogueLine[] }): { shotId: string; startSec: number; endSec: number; lines: string[] }[] {
  const spans = shotSpans(list);
  const out: { shotId: string; startSec: number; endSec: number; lines: string[] }[] = [];
  for (const sp of spans) {
    const heard = (list.dialogue ?? []).filter((l) => !l.voiceOver && l.startSec < sp.endSec && l.endSec > sp.startSec && l.shotId === sp.id);
    if (heard.length) out.push({ shotId: sp.id, startSec: sp.startSec, endSec: sp.endSec, lines: heard.map((l) => l.text) });
  }
  return out;
}
