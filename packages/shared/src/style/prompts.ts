/**
 * Style bible -> prompt words (pure). Three standalone pieces the planner stream wires later
 * (packages/llm/src/prompts/* is theirs):
 *  - stylePlannerBlock: the STYLE block for the shot-list planner (framing, lens, moves, acting rules per shot);
 *  - styleKeyframeLines: lines for a keyframe (still image) prompt;
 *  - styleVideoLines: lines for an image-to-video prompt (motion and acting only: the look is already in the keyframe).
 * Every line ends with a full stop and names no real person.
 */
import { getStyleBible, isStyleBibleId, type FramingRule, type StyleBible, type StyleBibleId } from "./bibles";

const FRAMING_WORDS: Record<FramingRule, string> = {
  centred: "centred composition, the subject in the middle of the frame",
  symmetric: "perfectly symmetrical composition",
  "rule-of-thirds": "rule-of-thirds composition",
};

const sentence = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1).replace(/[.\s]+$/, "")}.`;
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const lensWords = (b: StyleBible) => `${b.lens.mm.map((m) => `${m}mm`).join(" / ")} lenses: ${b.lens.notes}`;

function bible(style: StyleBible | StyleBibleId): StyleBible {
  if (typeof style !== "string") return style;
  if (!isStyleBibleId(style)) throw new Error(`unknown style bible "${String(style)}"`);
  return getStyleBible(style);
}

/** Keyframe (still image) prompt lines: composition, palette, lens, acting in the pose, grade. */
export function styleKeyframeLines(style: StyleBible | StyleBibleId): string[] {
  const b = bible(style);
  return [
    sentence(`${list(b.framing.map((f) => FRAMING_WORDS[f]))}; ${b.framingNotes[0]}`),
    sentence(`Palette: ${list(b.palette)}; no ${list(b.avoidColours)}`),
    sentence(lensWords(b)),
    sentence(`Expressions: ${b.acting.notes}`),
    sentence(`Grade: ${b.grade}`),
  ];
}

/** Image-to-video prompt lines: how the camera may move and how people act (the keyframe already holds the look). */
export function styleVideoLines(style: StyleBible | StyleBibleId): string[] {
  const b = bible(style);
  return [
    sentence(`Camera: ${b.moves.rule}; never ${list(b.moves.never)}`),
    sentence(`Acting: ${b.acting.notes}`),
    sentence(`Keep the ${list(b.framing.map((f) => FRAMING_WORDS[f].split(",")[0]!))} and the ${b.palette.slice(0, 3).join(", ")} palette throughout`),
  ];
}

/** The planner's STYLE block (one string, newline separated): the rules every shot of the film must follow. */
export function stylePlannerBlock(style: StyleBible | StyleBibleId): string {
  const b = bible(style);
  return [
    `Style bible "${b.label}" (every shot follows it):`,
    `FRAMING: ${list(b.framing.map((f) => FRAMING_WORDS[f]))}. ${b.framingNotes.map(sentence).join(" ")}`,
    `PALETTE: sets, wardrobe and light built from ${list(b.palette)}; never ${list(b.avoidColours)}.`,
    `LENSES: ${sentence(lensWords(b))} Pick "spec.lensMm" from ${b.lens.mm.join(", ")}.`,
    `CAMERA MOVES: ${sentence(b.moves.rule)} Allowed: ${b.moves.allowed.join(", ")}. Never: ${b.moves.never.join(", ")}.`,
    `ACTING: ${sentence(b.acting.notes)}`,
    `GRADE: ${sentence(b.grade)}`,
  ].join("\n");
}

/** A lens from the bible's package nearest to the one a shot asked for (the planner check / spec fill can use it). */
export function nearestStyleLens(style: StyleBible | StyleBibleId, mm: number): number {
  const b = bible(style);
  return b.lens.mm.reduce((best, m) => (Math.abs(m - mm) < Math.abs(best - mm) ? m : best), b.lens.mm[0]!);
}
