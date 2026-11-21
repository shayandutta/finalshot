/**
 * Small word helpers shared by the planner checks, the keyframe gate and the golden ledger
 * (supervisor review, 2026-11-21).
 */

/** A crude English stem, so "walks", "walking" and "walked" match: suffix off, doubled consonant and final e dropped. */
export function wordStem(word: string): string {
  let w = word.toLowerCase();
  for (const suf of ["ing", "ed", "es", "s"]) {
    if (w.endsWith(suf) && w.length - suf.length >= 3) {
      w = w.slice(0, -suf.length);
      break;
    }
  }
  if (w.length > 3 && w[w.length - 1] === w[w.length - 2] && !/[aeiouls]/.test(w[w.length - 1]!)) w = w.slice(0, -1); // running -> runn -> run
  if (w.length > 3 && w.endsWith("e")) w = w.slice(0, -1); // drive -> driv (drives -> driv)
  return w;
}

const SMALL = new Set(["a", "an", "the", "of", "to", "in", "on", "at", "with", "and", "or", "his", "her", "their", "its", "up", "down", "over", "into", "for", "by", "from"]);

/** Stems of the content words in a text. */
export function stems(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => !SMALL.has(w)).map(wordStem));
}

/** True when every content word of `phrase` appears in `text` in some form ("reads a letter" in "reading the letter"). */
export function phraseInText(phrase: string, text: string): boolean {
  const want = [...stems(phrase)];
  if (!want.length) return false;
  const have = stems(text);
  return want.every((w) => have.has(w));
}

/** Public places where passers-by belong (supervisor review item 3): their count is not the planned people. */
const PUBLIC_PLACE = /\b(streets?|road|avenue|alley|markets?|bazaar|stalls?|square|plaza|station|platform|bus|train|tram|subway|metro|airport|terminal|caf[eé]s?|coffee shop|restaurant|bar|pub|diner|shop|store|mall|crowd(ed)?|city|downtown|sidewalk|pavement|crosswalk|festival|fair|park|beach|promenade|pier|harbou?r|stadium|concert|queue)\b/i;
/** The text asks for an empty place / a lone person, so extras are not allowed. */
const ALONE = /\b(alone|empty|deserted|abandoned|nobody|no one|no-one|solitary|lone(ly)?|isolated|by (him|her|them)sel(f|ves))\b/i;

export function isPublicPlace(text: string): boolean {
  return PUBLIC_PLACE.test(text);
}
export function saysAlone(text: string): boolean {
  return ALONE.test(text);
}

/** The phrase's verb (its first content word: "reads a letter" -> read) appears in the text in some form. */
export function verbInText(phrase: string, text: string): boolean {
  const first = (phrase.toLowerCase().match(/[a-z]+/g) ?? []).find((w) => !SMALL.has(w));
  return !!first && stems(text).has(wordStem(first));
}
