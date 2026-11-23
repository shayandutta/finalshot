/**
 * Small states the plan implies (Shayan 2026-11-23): held props (a hand must visibly hold them), wardrobe states
 * (hood up, glasses on, sleeves rolled, coat open) and the subject's pose (two consecutive shots in one place should
 * not repeat it). Pure text rules, shared by the spec resolver, the planner checks and the keyframe judge.
 */

const HOLD_VERBS = "holds|holding|held|carries|carrying|carried|grips|gripping|clutches|clutching|clasps|clasping|raises|raising|lifts|lifting|clutched|grasps|grasping|cradles|cradling|wields|wielding";
const DET = "a|an|the|his|her|their|its|one|two";
const HOLD = new RegExp(`\\b(?:${HOLD_VERBS})\\s+(?:up\\s+)?(?:(?:${DET})\\s+)?([a-z][a-z -]*)`, "gi");
/** Words that end the object's name ("holds a lantern HIGH over her head"). */
const STOP = new Set(["in", "over", "above", "high", "aloft", "against", "to", "toward", "towards", "under", "with", "by", "at", "close", "tight", "tightly", "up", "out", "while", "as", "and", "on", "into", "from", "for", "of", "near", "beside", "before", "behind", "low", "overhead", "open", "closed", "shut", "lit", "unlit", "upright", "steady", "firmly", "loosely", "ready", "that", "which", "who", "she", "he", "they", "then"]);
/** Not objects: body parts and abstract words a hold verb can take ("raises her hand", "holds his breath"). */
const NOT_OBJECT = /^(?:hands?|arms?|heads?|chin|gaze|eyes?|breath|hope|position|pose|still|steady|on|back|face|shoulders?|fists?|palms?|fingers?|it|them|him|her)$/i;

/** Pure: the objects a person holds or carries in this text ("She holds a red umbrella over him" -> ["red umbrella"]). */
export function heldObjects(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(HOLD)) {
    const words: string[] = [];
    for (const w of m[1]!.toLowerCase().split(/\s+/)) { if (!w || STOP.has(w) || words.length >= 4) break; words.push(w); }
    const obj = words.join(" ");
    const last = obj.split(" ").at(-1) ?? "";
    if (!obj || NOT_OBJECT.test(last) || NOT_OBJECT.test(obj)) continue;
    if (!out.includes(obj)) out.push(obj);
  }
  return out;
}

/** Wardrobe states the lock must hold: [item pattern, the state words]. */
const STATE_RULES: { item: RegExp; label: string; states: [RegExp, string][] }[] = [
  { item: /\bhood\b/i, label: "hood", states: [[/\bhood\s+(?:is\s+)?(?:up|raised|pulled up|drawn up|over (?:his|her|their) head)\b|\b(?:pulls?|pulled|raises?|raised)\s+(?:up\s+)?(?:his|her|their|the)\s+hood\b|\bhooded\b/i, "hood up"], [/\bhood\s+(?:is\s+)?(?:down|lowered|back|pushed back)\b/i, "hood down"]] },
  { item: /\b(?:glasses|spectacles|sunglasses)\b/i, label: "glasses", states: [[/\b(?:glasses|spectacles|sunglasses)\s+(?:is\s+|are\s+)?(?:on|worn)\b|\bwear(?:s|ing)\s+(?:\w+\s+){0,2}(?:glasses|spectacles|sunglasses)\b/i, "glasses on"], [/\b(?:glasses|spectacles|sunglasses)\s+(?:are\s+)?(?:off|removed|in (?:his|her|their) hand|pushed up)\b|\bwithout (?:his|her|their) (?:glasses|spectacles)\b/i, "glasses off"]] },
  { item: /\bsleeves?\b/i, label: "sleeves", states: [[/\bsleeves?\s+(?:are\s+)?rolled(?:\s+up)?\b|\brolled[- ]up sleeves\b/i, "sleeves rolled up"], [/\bsleeves?\s+(?:are\s+)?(?:down|unrolled)\b/i, "sleeves down"]] },
  { item: /\b(?:coat|jacket|cardigan|overcoat|parka|raincoat)\b/i, label: "coat", states: [[/\b(?:coat|jacket|cardigan|overcoat|parka|raincoat)\s+(?:is\s+|hangs\s+|hanging\s+)?(?:open|unbuttoned|unzipped)\b|\b(?:open|unbuttoned|unzipped)\s+(?:\w+\s+)?(?:coat|jacket|cardigan|overcoat|parka|raincoat)\b/i, "coat open"], [/\b(?:coat|jacket|cardigan|overcoat|parka|raincoat)\s+(?:is\s+)?(?:closed|buttoned(?: up)?|zipped(?: up)?|done up)\b|\b(?:buttoned|zipped)[- ]up\s+(?:\w+\s+)?(?:coat|jacket|cardigan|overcoat|parka|raincoat)\b/i, "coat closed"]] },
];

/** Pure: the wardrobe states named in a text ("her hood up, glasses on" -> ["hood up", "glasses on"]). */
export function wardrobeStatesIn(text: string): string[] {
  const out: string[] = [];
  for (const r of STATE_RULES) {
    if (!r.item.test(text)) continue;
    for (const [re, state] of r.states) if (re.test(text)) { out.push(state); break; }
  }
  return out;
}

/** Pure: merge states, later ones replacing earlier ones of the same item ("hood up" then "hood down" = "hood down"). */
export function mergeStates(base: string[], over: string[]): string[] {
  const key = (s: string) => s.split(" ")[0]!;
  const m = new Map(base.map((s) => [key(s), s]));
  for (const s of over) m.set(key(s), s);
  return [...m.values()];
}

/** Pose words (stems) that describe what the body does at the first instant. */
const POSE = /\b(rais|lift|hold|held|kneel|knelt|sit|sat|seated|stand|stood|crouch|squat|lean|walk|run|lie|lying|lay|reach|point|wave|carr|hunch|bent|bend|look(?:s|ing)? up|look(?:s|ing)? down|arms? (?:crossed|folded|outstretched|wide)|overhead|aloft|high)\w*/gi;

/**
 * Pure: a pose key for a shot's first instant: the pose words + what is held, normalised (two shots with the same key
 * show the subject in the same pose). "" when the text names no pose.
 */
export function poseKey(text: string, explicit?: string): string {
  if (explicit?.trim()) return explicit.trim().toLowerCase().replace(/\s+/g, " ");
  const norm = (w: string) => {
    const x = w.toLowerCase();
    if (/^(?:rais|lift|high|overhead|aloft)/.test(x)) return "raise"; // "raises the lantern" = "holds the lantern high"
    if (/^(?:hold|held|carr|clutch|grip)/.test(x)) return "hold";
    if (/^(?:knelt|kneel)/.test(x)) return "kneel";
    if (/^(?:sat|sit|seated)/.test(x)) return "sit";
    if (/^(?:stood|stand)/.test(x)) return "stand";
    if (/^(?:lying|lay|lie)/.test(x)) return "lie";
    return x.replace(/(?:ing|ed|es|s)$/, "");
  };
  let words = [...new Set([...text.matchAll(POSE)].map((m) => norm(m[0])))];
  if (words.length > 1) words = words.filter((w) => w !== "hold"); // holding is not a pose when another one is named
  if (!words.length) return "";
  const held = heldObjects(text).map((o) => o.split(" ").at(-1)!);
  return [...new Set([...words, ...held])].sort().join(" ");
}
