/**
 * Round 2c (Shayan 2026-11-26): "if we are asking users for input, then it cant reject the user based film making. if
 * theres an issue, prompt the user that this thing is mismatching ... give room to the user to fix it, better if very
 * little to no tokens burnt for this initial check".
 *
 * preflight(input) is that check: code only (0 tokens), the same in the composer (live, as the user types and attaches,
 * and on Send) and on the server (session create). [] = everything fits, the film starts. Otherwise a short list of
 * plain questions, each with one-tap fixes that patch the input (applyPreflightPatch) and a "go anyway" default where
 * one makes sense. A question the user accepted (patch.ack) is never asked again for that film.
 *
 * The text rules are few and precise on purpose: a false alarm is worse than a miss (subtler contradictions are asked
 * by the planner, which already runs: ShotList.questions).
 */
import { WORDS_PER_SEC } from "./creative";
import { inputQuestions, type FilmInputs } from "./inputs/filmInputs";
import { parseMentions } from "./library";
import { VIDEO_CHOICES } from "./models";
import type { PreflightOption, PreflightPatch, PreflightQuestion } from "./preflightTypes";
import { pickedAiVoice } from "./voice/aiVoice";
import { getWorkflow, isWorkflowId, workflowPresetFor } from "./workflows";

export type { PreflightOption, PreflightPatch, PreflightQuestion, ShotEditPatch } from "./preflightTypes";

export interface PreflightLibraryItem { handle: string; kind: string; name?: string; labelText?: string | null }
export interface PreflightAttachment { id: string; hasFace?: boolean | null; consent?: boolean }

export interface PreflightInput {
  text: string;
  inputKind?: "idea" | "script";
  aspect: string;
  durationSec: number;
  workflow?: string;
  style?: string;
  inputs?: FilmInputs;
  /** the attached photos (hasFace from the upload's face check, consent from the user's yes) */
  attachments?: PreflightAttachment[];
  /** the user's Library; undefined = not known here (the @handle checks are skipped, never guessed) */
  library?: PreflightLibraryItem[];
  videoModel?: string;
  /** video models that cannot run on this server: id -> why (GET /quickstart/video-models) */
  videoModelOff?: Record<string, string>;
  /** why the AI voice cannot run here (no ELEVENLABS_API_KEY), or null/undefined when it can */
  aiVoiceOff?: string | null;
  /** question ids the user accepted as they are */
  acks?: string[];
  scriptFit?: "tighten" | "best_parts";
}


const NUMBER_WORDS: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6 };
const PEOPLE_NOUNS = "people|friends|sisters|brothers|siblings|women|men|kids|children|girls|boys|strangers|colleagues|teenagers";
/** Words that make two opposites a sequence, not a contradiction ("from night to daylight", "then it rains"). */
const SEQUENCE = /\b(then|later|until|after|before|becomes?|turns?|into|from .+ to|next|meanwhile|while|when|flashback|dream|memory|remembers?|cuts? to|switch(es)?|snaps?)\b/i;

/** Self-contradictions in one sentence (small list; false alarms are worse than misses). */
const PAIRS: { id: string; a: RegExp; b: RegExp; aWord: string; bWord: string }[] = [
  { id: "night_day", a: /\b(at night|night-?time|midnight|in the dark of night)\b/i, b: /\b(bright sun(light|shine)?|daylight|broad daylight|midday sun|noon sun|sunny)\b/i, aWord: "night", bWord: "bright daylight" },
  { id: "indoors_outdoors", a: /\bindoors\b/i, b: /\boutdoors\b/i, aWord: "indoors", bWord: "outdoors" },
  { id: "alone_together", a: /\b(all alone|completely alone|by (him|her|them)self|on (his|her|their) own)\b/i, b: /\b(together with|with (his|her|their|my) (friends|family|team|kids|children|partner|wife|husband|brother|sister|parents))\b/i, aWord: "alone", bWord: "with others" },
  { id: "rain_clear", a: /\b(rain(ing|s)?|pouring rain|downpour|drizzle)\b/i, b: /\b(clear (blue )?sky|cloudless|not a cloud)\b/i, aWord: "rain", bWord: "a clear sky" },
];

const sentences = (t: string) => t.split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
const wordCount = (t: string) => (t.trim() ? t.trim().split(/\s+/).length : 0);

/** The words that are spoken: an M4/M5 script is all lines; a pasted screenplay, its dialogue (NAME: line, or quotes). */
export function spokenWords(text: string, scriptOnly: boolean): number {
  if (scriptOnly) return wordCount(text);
  let n = 0;
  for (const line of text.split(/\n/)) {
    const m = line.match(/^\s*[A-Z][A-Z .'-]{1,30}:\s*(.+)$/);
    if (m) n += wordCount(m[1]!.replace(/\([^)]*\)/g, ""));
    else for (const q of line.matchAll(/["“]([^"”]{2,})["”]/g)) n += wordCount(q[1]!);
  }
  return n;
}

/** How many people the text says are in it ("two friends", "3 sisters"), or 0 when it does not say. */
export function peopleNamed(text: string): number {
  const m = text.match(new RegExp(`\\b(two|three|four|five|six|[2-6])\\s+(?:[a-z-]+\\s+)?(?:${PEOPLE_NOUNS})\\b`, "i"));
  return m ? NUMBER_WORDS[m[1]!.toLowerCase()] ?? 0 : 0;
}

const ack = (id: string, label = "Go anyway"): PreflightOption => ({ label, patch: { ack: id } });

/** The check. Pure, synchronous, no network, no LLM. */
export function preflight(input: PreflightInput): PreflightQuestion[] {
  const out: PreflightQuestion[] = [];
  const text = input.text ?? "";
  const preset = workflowPresetFor({ workflow: input.workflow, style: input.style });

  // 1. what the user brought (photos / video / audio / script / voice): the §4h-7 questions, with fixes
  if (input.inputs) out.push(...inputQuestions(input.inputs));

  // 2. a face photo without the user's yes: the consent question inline (one tap, then go)
  for (const a of input.attachments ?? []) {
    if (a.hasFace && !a.consent) out.push({ id: `consent:${a.id}`, text: "Is the person in your photo you, or do you have their permission?",
      options: [{ label: "Yes, I have permission", patch: { consent: [a.id] } }, { label: "Remove the photo", patch: { removeAttachment: a.id } }] });
  }

  // 3. a video model this server cannot run: switch to one that can (the film goes on)
  if (input.videoModel && input.videoModelOff?.[input.videoModel]) {
    const picked = VIDEO_CHOICES.find((c) => c.id === input.videoModel)?.label ?? input.videoModel;
    const ok = VIDEO_CHOICES.filter((c) => !input.videoModelOff![c.id]);
    if (ok.length) out.push({ id: "model:unavailable", text: `${picked} can't run here (${input.videoModelOff[input.videoModel]}). Use another video model?`, default: 0,
      options: ok.slice(0, 3).map((c) => ({ label: `Use ${c.label}`, patch: { videoModel: c.id } })) });
  }

  // 4. an AI voice picked, but the AI voice is not set up here
  if (input.aiVoiceOff && pickedAiVoice(input.inputs)) out.push({ id: "voice:ai_off", text: `The AI voice isn't available here (${input.aiVoiceOff}). Go without it, or add a recording of your voice?`, default: 0,
    options: [{ label: "Go without the AI voice", patch: { inputs: { voice: null } } }, { label: "Add a recording", patch: { client: "attach" } }] });

  // 5. the preset cannot make this frame / this length
  if (!(preset.aspects as string[]).includes(input.aspect)) out.push({ id: "preset:aspect", text: `${preset.label} is made in ${preset.aspects.join(", ")}, not ${input.aspect}.`, default: 0,
    options: preset.aspects.slice(0, 3).map((a) => ({ label: `Use ${a}`, patch: { aspect: a } })) });
  if (input.durationSec > preset.maxSec) out.push({ id: "preset:length", text: `${preset.label} runs at most ${preset.maxSec} s, and you picked ${input.durationSec} s.`, default: 0,
    options: [{ label: `Make it ${preset.maxSec} s`, patch: { durationSec: preset.maxSec } }, ...(input.workflow !== "cinematic" ? [{ label: "Make it a Short film instead", patch: { workflow: "cinematic" } }] : [])] });

  // 6. a script longer than the film (spoken at ~2.5 words a second)
  const scriptOnly = !!input.inputs?.script?.trim();
  if (!input.scriptFit && (scriptOnly || input.inputKind === "script")) {
    const spoken = spokenWords(input.inputs?.script ?? text, scriptOnly);
    const needSec = Math.ceil(spoken / WORDS_PER_SEC);
    if (needSec > input.durationSec + 2) {
      const max = Math.min(preset.maxSec, 60);
      const fit = Math.min(max, Math.ceil(needSec / 5) * 5);
      out.push({ id: "script:too_long", text: `Your script takes about ${needSec} s to say, but the film is ${input.durationSec} s.`, default: 0,
        options: [...(fit > input.durationSec ? [{ label: `Make it ${fit} s`, patch: { durationSec: fit } }] : []), { label: "Tighten the script to fit", patch: { scriptFit: "tighten" as const } }, { label: `Keep ${input.durationSec} s, use the best parts`, patch: { scriptFit: "best_parts" as const } }] });
    }
  }

  // 7. @handles: not in the Library; a product without its label text
  if (input.library) {
    for (const h of parseMentions(text)) {
      const item = input.library.find((i) => i.handle.toLowerCase() === h);
      const at = text.match(new RegExp(`@${h.replace(/[-]/g, "\\-")}`, "i"))?.[0] ?? `@${h}`;
      if (!item) out.push({ id: `mention:${h}`, text: `${at} isn't in your Library.`, default: 0,
        options: [{ label: "Use it as a plain name", patch: { textReplace: { from: at, to: at.slice(1) } } }, { label: "Add it to the Library", patch: { client: "library" } }] });
      else if (item.kind === "product" && !item.labelText?.trim()) out.push({ id: `label:${h}`, text: `${item.name ?? at} has no label text saved, so its packaging may show made-up words or none.`, default: 0,
        options: [ack(`label:${h}`, "Go without label text"), { label: "Add the label text", patch: { client: "library" } }] });
    }
  }

  // 8. people named in the text vs the photos / actors given
  const named = peopleNamed(text);
  const given = (input.attachments ?? []).filter((a) => a.hasFace).length + (input.library ? parseMentions(text).filter((h) => input.library!.some((i) => i.handle.toLowerCase() === h && i.kind === "actor")).length : 0) + (input.inputs?.photos.length ? 1 : 0);
  if (named && given && named > given) out.push({ id: "people:count", text: `Your text has ${named} people, but you gave ${given === 1 ? "a photo of 1" : `photos of ${given}`}. The others will be invented.`, default: 0,
    options: [ack("people:count", "Invent the others"), { label: "Add photos", patch: { client: "attach" } }] });

  // 9. self-contradictions in one sentence (night vs bright daylight, indoors vs outdoors, alone vs with others, rain vs clear sky)
  for (const s of sentences(text)) {
    if (SEQUENCE.test(s)) continue;
    for (const p of PAIRS) {
      if (out.some((q) => q.id === `text:${p.id}`)) continue;
      if (p.a.test(s) && p.b.test(s)) out.push({ id: `text:${p.id}`, text: `"${s.length > 90 ? `${s.slice(0, 87)}…` : s}" says both ${p.aWord} and ${p.bWord}. Which is it?`, default: 2,
        options: [{ label: `It's ${p.aWord}`, patch: { textAppend: `(It is ${p.aWord}, not ${p.bWord}.)` } }, { label: `It's ${p.bWord}`, patch: { textAppend: `(It is ${p.bWord}, not ${p.aWord}.)` } }, ack(`text:${p.id}`, "Keep both")] });
    }
  }

  const acks = new Set(input.acks ?? []);
  return out.filter((q) => !acks.has(q.id));
}

/** One answer applied to the input (the composer and the server use the same rules). Server-only patches are ignored. */
export function applyPreflightPatch(input: PreflightInput, patch: PreflightPatch, nowIso = new Date().toISOString()): PreflightInput {
  let next: PreflightInput = { ...input };
  if (patch.durationSec !== undefined) next.durationSec = patch.durationSec;
  if (patch.aspect) next.aspect = patch.aspect;
  if (patch.videoModel) next.videoModel = patch.videoModel;
  if (patch.workflow && isWorkflowId(patch.workflow)) {
    const p = getWorkflow(patch.workflow);
    next = { ...next, workflow: patch.workflow, aspect: (p.aspects as string[]).includes(next.aspect) ? next.aspect : p.aspects[0]!, durationSec: Math.min(next.durationSec, p.maxSec) };
  }
  if (patch.textReplace) next.text = next.text.split(patch.textReplace.from).join(patch.textReplace.to);
  if (patch.textAppend) next.text = `${next.text.trimEnd()} ${patch.textAppend}`;
  if (patch.inputs && next.inputs) next.inputs = patchInputs(next.inputs, patch.inputs, nowIso);
  if (patch.ack) next.acks = [...new Set([...(next.acks ?? []), patch.ack])];
  if (patch.consent?.length) next.attachments = (next.attachments ?? []).map((a) => (patch.consent!.includes(a.id) ? { ...a, consent: true } : a));
  if (patch.removeAttachment) next.attachments = (next.attachments ?? []).filter((a) => a.id !== patch.removeAttachment);
  if (patch.scriptFit) next.scriptFit = patch.scriptFit;
  return next;
}

/** FilmInputs with a patch: null removes a field; a clone's consentAt "now" becomes the time of the answer. */
export function patchInputs(inputs: FilmInputs, patch: Record<string, unknown>, nowIso = new Date().toISOString()): FilmInputs {
  const out: Record<string, unknown> = { ...inputs };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else if (k === "voice" && (v as { consentAt?: string }).consentAt === "now") out[k] = { ...(v as object), consentAt: nowIso };
    else out[k] = v;
  }
  return out as FilmInputs;
}

/** The planner's note for a script longer than the film (Round 2c: the user picked it). */
export function scriptFitNote(fit: "tighten" | "best_parts" | undefined, durationSec: number): string | undefined {
  if (fit === "tighten") return `The user's script is longer than the ${durationSec} s film: they asked to TIGHTEN it to fit (shorter lines, same meaning, same order).`;
  if (fit === "best_parts") return `The user's script is longer than the ${durationSec} s film: they asked to KEEP ${durationSec} s and use only its best parts (their words, unchanged; skip the weaker lines).`;
  return undefined;
}

/**
 * Photo vs text place mismatch, from the reference-reading call that already runs (its interior flag; no new call):
 * the user's place photo is indoors but the text names an outdoor-only place, or the other way round.
 */
const OUTDOOR = /\b(beach|forest|mountain|desert|ocean shore|seaside|meadow|jungle|cliff|on the street|in the park|rooftop|field)\b/i;
const INDOOR = /\b(bedroom|kitchen|living room|bathroom|office|classroom|corridor|hallway|inside (his|her|their|the|a) (house|flat|apartment|room))\b/i;
export function placePhotoMismatch(text: string, refs: { role: string; interior?: boolean }[]): PreflightQuestion | undefined {
  const plate = refs.find((r) => r.role === "location" && r.interior !== undefined);
  if (!plate) return undefined;
  const word = plate.interior ? text.match(OUTDOOR)?.[0] : text.match(INDOOR)?.[0];
  if (!word) return undefined;
  return { id: "place:photo_vs_text", text: `Your place photo looks ${plate.interior ? "indoors" : "outdoors"}, but your text says "${word}".`, default: 0,
    options: [ack("place:photo_vs_text", "Use my photo's place"), { label: `Use the ${word} (photo for the look only)`, patch: { replan: `Set the film where my text says (${word}); use my place photo only for its colours and light.` } }] };
}
