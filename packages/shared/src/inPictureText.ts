import { z } from "zod";
import { blockingFor, type Blocking } from "./blocking";
import { labelMatch } from "./productCheck";

/**
 * Planned in-picture text (docs/ADS_GAP_ANALYSIS.md gap #8): the reference ads' signs, box labels and screens read
 * correctly ("EXCHANGE YOUR WEIGHT", a boxed "HUSBAND"). The planner writes spec.text per shot when the story needs
 * readable words; the keyframe prompt carries the exact words; a vision judge READS the frame back (it is never told the
 * words, as in E2's product check) and code compares with labelMatch / editDistance (productCheck.ts). Pure; the judge
 * prompt lives in packages/llm/src/prompts/textCheck.ts. TextJudge is the interface; the worker's keyframe gate wires it to
 * the judge chain (apps/worker/src/generation/textGate.ts, gap #4).
 */

export const TEXT_PLACES = ["sign", "label", "screen", "title"] as const;
export type TextPlace = (typeof TEXT_PLACES)[number];

export const PlannedTextSchema = z.object({
  text: z.string().min(1).max(60), // the exact words, as printed (capitals as they should appear)
  where: z.enum(TEXT_PLACES),
  mustRead: z.boolean(), // the viewer must read it for the story (a hard check); false = set dressing (a soft check)
});
export type PlannedText = z.infer<typeof PlannedTextSchema>;
export const PlannedTextListSchema = z.array(PlannedTextSchema).max(3);

/** Image models spell short text best: a must-read line has at most this many words (TUNING, NOT MEASURED). */
export const MUST_READ_MAX_WORDS = 5;
const words = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;
const norm = (t: string) => t.toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();

const WHERE_WORDS: Record<TextPlace, string> = { sign: "on the sign", label: "on the label", screen: "on the screen", title: "as a title in the picture" };

/** The keyframe lines for a shot's planned text: the exact words, where they are, spelled letter for letter. Pure. */
export function plannedTextLines(text: readonly PlannedText[] | undefined): string[] {
  return (text ?? []).map((t) => `Readable text ${WHERE_WORDS[t.where]}: "${t.text}", spelled exactly letter for letter, crisp, evenly printed and fully in view`);
}

/** The video line that keeps the planned words still and sharp. Pure; undefined without planned text. */
export function plannedTextMotion(text: readonly PlannedText[] | undefined): string | undefined {
  if (!text?.length) return undefined;
  return `The writing ${text.map((t) => `"${t.text}"`).join(" and ")} stays exactly as printed, sharp and unchanged`;
}

type TShot = { id: string; locationId: string | null; scene?: number; spec?: { text?: PlannedText[]; userFields?: string[] } };

/**
 * Plan checks for spec.text (the repair loop; a no-op without it): a must-read line is short (image models misspell
 * long text), no line twice in one shot, and a sign in a blocked set says one of the set's signs word for word (the
 * same signage in every angle, blocking.ts). Pure.
 */
export function checkPlannedText(list: { blocking?: Blocking[]; shots: TShot[] }): string[] {
  const errors: string[] = [];
  for (const s of list.shots) {
    const items = s.spec?.text ?? [];
    if (!items.length || s.spec?.userFields?.includes("text")) continue;
    for (const t of items) if (t.mustRead && words(t.text) > MUST_READ_MAX_WORDS) errors.push(`shot ${s.id}: the must-read text "${t.text}" has ${words(t.text)} words; at most ${MUST_READ_MAX_WORDS} (image models misspell long text): shorten it`);
    const seen = items.map((t) => norm(t.text));
    if (new Set(seen).size !== seen.length) errors.push(`shot ${s.id} lists the same text twice in "spec.text"; list each piece of writing once`);
    const b = blockingFor(list, s);
    if (b?.signage.length) {
      const signs = b.signage.map((x) => norm(x.text));
      for (const t of items) if (t.where === "sign" && !signs.includes(norm(t.text))) errors.push(`shot ${s.id}: the sign "${t.text}" is not one of its set's signs (${b.signage.map((x) => `"${x.text}"`).join(", ")}); a sign says the same words in every angle: use the blocking's text or add it to the blocking's "signage"`);
    }
  }
  return errors;
}

/**
 * What the judge reads in a frame: every piece of writing it can see, transcribed exactly (hidden letters left out).
 * box (textread-v2, optional): [ymin, xmin, ymax, xmax] on a 0-1000 scale; read leniently (textBox) so a bad box never
 * rejects a reading.
 */
export const TextReadingSchema = z.object({ items: z.array(z.object({ text: z.string().max(200), where: z.string().max(80).optional(), box: z.array(z.number()).optional() })).max(12) });
export type TextReading = z.infer<typeof TextReadingSchema>;

/** The read-back judge: reads one frame (it is not told the expected words). A fake in tests; a vision model later. */
export type TextJudge = (frame: Buffer, places: TextPlace[]) => Promise<TextReading>;

export interface TextCheckResult {
  /** a must-read line that is misspelled, cut off or unreadable: redraw the frame */
  hard: string[];
  /** set-dressing text that came out misspelled: noted, never a redraw on its own */
  soft: string[];
}

/** Compare the planned text with what the judge read (labelMatch: misspelled vs partly hidden vs unreadable). Pure. */
export function textProblems(planned: readonly PlannedText[], reading: TextReading): TextCheckResult {
  const read = reading.items.map((i) => i.text).join(" ");
  const out: TextCheckResult = { hard: [], soft: [] };
  for (const t of planned) {
    const m = labelMatch(t.text, read);
    if (m.status === "exact") continue;
    if (m.status === "misspelled") (t.mustRead ? out.hard : out.soft).push(`the ${t.where} text is misspelled (${m.wrong.map((w) => `"${w.read}" for "${w.expected}"`).join(", ")}): print exactly "${t.text}"`);
    else if (t.mustRead) out.hard.push(`the ${t.where} text "${t.text}" is ${m.status === "unreadable" ? "not readable" : `partly missing (${m.missing.join(" ")} not visible)`}: show it whole, crisp and in view`);
  }
  return out;
}

/** Read one frame back and judge its planned text (no planned text = nothing to read, no judge call). */
export async function readBackText(judge: TextJudge, frame: Buffer, planned: readonly PlannedText[] | undefined): Promise<TextCheckResult> {
  if (!planned?.length) return { hard: [], soft: [] };
  const reading = await judge(frame, [...new Set(planned.map((t) => t.where))]);
  return textProblems(planned, reading);
}
