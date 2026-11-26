/**
 * WORKFLOWS_PLAN §4d / Phase 6: "real as hell" checks on keyframes, like E2's product check: a vision judge only READS
 * the frame (counts, sides, transcribed sign text); this module DECIDES, in code, from the place pack's rules (traffic
 * side, sign script, negatives), never from hardcoded Tokyo values. Pure.
 *   crowdSanity  (hard): merged bodies, extra limbs, smeared faces, clones, people inside vehicles -> redraw
 *   trafficSide  (hard): moving traffic on the wrong side of the road, vehicles that do not belong to the place
 *   signageText  (soft): a real brand, gibberish lettering near the camera, readable nonsense -> redraw that shot only
 */
import type { PlacePack } from "./places/types";
import type { FrameCheckId } from "./workflows/types";

export type RealismCheckId = Extract<FrameCheckId, "crowdSanity" | "trafficSide" | "signageText">;
export const REALISM_CHECKS: readonly RealismCheckId[] = ["crowdSanity", "trafficSide", "signageText"];

/** What the crowd judge reports (it counts and describes; it does not decide). */
export type CrowdReading = {
  people: number;
  mergedBodies: number;
  extraLimbs: number;
  smearedFaces: number;
  /** groups of two or more people who are the same person (same face and clothes) */
  clones: number;
  /** people drawn inside or through a vehicle, a wall or another person */
  intersecting: number;
}

/** What the traffic judge reports. */
export type TrafficReading = {
  roadVisible: boolean;
  movingVehicles: number;
  /** which side of the road the moving vehicles keep to, from the camera's view of the traffic direction */
  drivingSide: "left" | "right" | "mixed" | "unclear" | "none";
  /** short descriptions of the vehicle types seen ("boxy taxi with a roof lamp", "yellow cab") */
  vehicles: string[];
}

/** What the signage judge reports: every sign whose text can be made out, transcribed as seen. */
export type SignReading = {
  text: string;
  script: "latin" | "japanese" | "chinese" | "korean" | "arabic" | "devanagari" | "cyrillic" | "other";
  /** large in the frame or close to the camera (a viewer would try to read it) */
  nearCamera: boolean;
  /** the letters form real words the judge recognises */
  readsAsWords: boolean;
  /** a logo or the name of a real company or brand */
  brand: string | null;
}
export type SignageReading = { signs: SignReading[] };

/** Big global brands that must never appear on generated signs (a small, conservative list; the judge also flags any). */
export const BRAND_BLOCKLIST = ["coca-cola", "coca cola", "pepsi", "mcdonald", "starbucks", "nike", "adidas", "apple", "samsung", "sony", "uniqlo", "7-eleven", "seven eleven", "familymart", "lawson", "toyota", "honda", "nintendo", "google", "amazon", "netflix", "disney", "louis vuitton", "gucci", "chanel", "kfc", "burger king", "subway", "red bull", "shell"] as const;

export function crowdProblems(r: CrowdReading): string[] {
  const out: string[] = [];
  if (r.mergedBodies > 0) out.push(`crowd: ${r.mergedBodies} merged bod${r.mergedBodies === 1 ? "y" : "ies"} (people fused together): every person in the crowd is a separate, complete person`);
  if (r.extraLimbs > 0) out.push(`crowd: ${r.extraLimbs} ${r.extraLimbs === 1 ? "person has" : "people have"} extra or missing limbs: anatomically correct people only`);
  if (r.smearedFaces > 0) out.push(`crowd: ${r.smearedFaces} smeared or melted face${r.smearedFaces === 1 ? "" : "s"}: every face in the crowd is a real person's face`);
  if (r.clones > 0) out.push(`crowd: the same person appears more than once (${r.clones} clone group${r.clones === 1 ? "" : "s"}): every passer-by is a different person`);
  if (r.intersecting > 0) out.push(`crowd: ${r.intersecting} ${r.intersecting === 1 ? "person is" : "people are"} drawn inside or through a vehicle, a wall or another person: keep everyone apart`);
  return out;
}

export function trafficProblems(r: TrafficReading, pack: Pick<PlacePack, "name" | "traffic" | "negatives">): string[] {
  const out: string[] = [];
  const side = pack.traffic.side;
  if (side && r.roadVisible && r.movingVehicles > 0) {
    if (r.drivingSide === (side === "left" ? "right" : "left") || r.drivingSide === "mixed") out.push(`traffic: vehicles drive on the ${r.drivingSide === "mixed" ? "wrong side (mixed)" : r.drivingSide} in ${pack.name}; traffic keeps to the ${side.toUpperCase()} side of the road`);
  }
  if (!side && r.movingVehicles > 0) out.push(`traffic: ${pack.name} has no road traffic: remove the moving vehicles`);
  // vehicles the pack names as wrong ("yellow New York cabs", "cars driving on the right")
  const wrong = pack.negatives.filter((n) => /\b(?:car|cab|taxi|bus|truck|vehicle|van)s?\b/i.test(n) && !/\bdriving on\b/i.test(n));
  for (const v of r.vehicles) {
    const hit = wrong.find((n) => keywordsOf(n).some((k) => v.toLowerCase().includes(k)));
    if (hit) out.push(`traffic: "${v}" does not belong in ${pack.name} (${hit}): use ${pack.traffic.vehicles.slice(0, 2).join(", ")}`);
  }
  return out;
}

/** The distinctive words of a negative ("yellow New York cabs" -> yellow, new york): the vehicle noun alone is not enough. */
function keywordsOf(negative: string): string[] {
  const stop = new Set(["car", "cars", "cab", "cabs", "taxi", "taxis", "bus", "buses", "truck", "trucks", "vehicle", "vehicles", "van", "vans", "the", "a", "an", "of", "with"]);
  return negative.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2 && !stop.has(w));
}

/** Latin letters that do not read as words: no vowel in a long run, or a long consonant cluster. A conservative heuristic. */
export function looksLikeGibberish(text: string): boolean {
  const words = text.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4);
  if (!words.length) return false;
  const bad = words.filter((w) => !/[aeiouy]/.test(w) || /[bcdfghjklmnpqrstvwxz]{5,}/.test(w));
  return bad.length / words.length >= 0.5;
}

const SCRIPT_OF: Record<string, SignReading["script"][]> = { japanese: ["japanese", "chinese"], chinese: ["chinese"], korean: ["korean"], arabic: ["arabic"], devanagari: ["devanagari"], cyrillic: ["cyrillic"], latin: ["latin"] };

export function signageProblems(r: SignageReading, pack?: Pick<PlacePack, "name" | "signage">): string[] {
  const out: string[] = [];
  const expected = pack ? Object.keys(SCRIPT_OF).filter((k) => pack.signage.script.toLowerCase().includes(k)) : [];
  for (const s of r.signs) {
    const t = s.text.trim();
    const lower = t.toLowerCase();
    const brand = s.brand ?? BRAND_BLOCKLIST.find((b) => new RegExp(`\\b${b.replace(/[-.]/g, "[- .]?")}\\b`, "i").test(lower)) ?? null;
    if (brand) { out.push(`signage doesn't match the plan: a real brand on a sign ("${brand}"): signs say generic shop words only${pack ? ` (${pack.signage.words.slice(0, 4).join(", ")})` : ""}`); continue; }
    if (s.nearCamera && s.script === "latin" && (!s.readsAsWords || looksLikeGibberish(t))) out.push(`signage doesn't match the plan: gibberish lettering near the camera ("${t.slice(0, 40)}"): keep signs at a distance or at an angle, or make them say real generic words`);
    else if (s.nearCamera && !s.readsAsWords) out.push(`signage doesn't match the plan: a readable sign close to the camera says nonsense ("${t.slice(0, 40)}"): move it away or make it a real generic word`);
    if (expected.length && s.nearCamera && !expected.some((k) => SCRIPT_OF[k]!.includes(s.script)) && s.script !== "latin") out.push(`signage doesn't match the plan: a ${s.script} sign near the camera in ${pack!.name}, where signs are in ${pack!.signage.script}`);
  }
  return out;
}

/**
 * Which realism checks a shot gets: those its preset lists, only where they make sense: the crowd check where people
 * are around (a crowd place or 3+ people planned), traffic and signs only outdoors in a place with a pack.
 */
export function realismChecksForShot(listed: readonly FrameCheckId[], shot: { interior?: boolean; crowd?: boolean; people: number; pack?: PlacePack }): RealismCheckId[] {
  const on = REALISM_CHECKS.filter((c) => listed.includes(c));
  return on.filter((c) => {
    if (c === "crowdSanity") return !!shot.crowd || shot.people >= 3;
    if (shot.interior || !shot.pack) return false;
    return c === "trafficSide" ? shot.pack.traffic.side !== undefined : true;
  });
}

/**
 * Gap #17: a planned impossible element must not fail the realism reads that would see it as a defect: she splits into
 * three copies (the crowd judge counts clones), a ghost walks through a wall (an intersecting body), wings sprout from
 * his back (extra limbs), a bus flies over the roofs (a moving vehicle where the pack has none). The reads stay blind
 * (the judge never hears the plan); code takes out what the plan's surreal elements explain and records it as
 * "planned". Only the kind of defect the element names is forgiven; everything else still fails. Pure.
 */
export type SurrealLike = { element: string; behaviour: string; scale?: string };
const SURREAL_CLONES = /\b(?:clones?|cloned|copies|copy of (?:her|him|them)sel(?:f|ves)|duplicates?|duplicated|twins?|multipl(?:y|ies|ied)|mirror images?|doubles?|identical (?:copies|versions|selves))\b/i;
const SURREAL_THROUGH = /\b(?:merg(?:e|es|ed|ing)|melt(?:s|ed|ing)?|fus(?:e|es|ed|ing)|(?:passes|pass|walks?|walking|phases?|phasing|steps?|stepping|reaches?|reaching|sinks?|sinking) (?:in)?to|(?:passes|pass|walks?|walking|phases?|phasing|steps?|stepping|reaches?|reaching) through|ghost(?:ly|s)?|translucent|see-through|emerg(?:e|es|ed|ing) (?:from|out of))\b/i;
const SURREAL_LIMBS = /\b(?:wings?|tentacles?|extra (?:arms?|legs?|hands?)|(?:arms?|legs?) stretch(?:es|ing)?|many (?:arms|hands)|tails?|antlers|horns?)\b/i;
const SURREAL_FACES = /\b(?:faceless|no face|blank face|melting face|face melts|mask(?:ed)?|blurred face)\b/i;
const VEHICLE = /\b(?:car|cars|cab|cabs|taxi|taxis|bus|buses|truck|trucks|vehicle|vehicles|van|vans|train|trains|tram|trams|boat|boats|ship|ships|plane|planes|airplane|scooter|scooters|motorbike|bicycle|bike|rickshaw)\b/gi;
const singular = (w: string) => { const l = w.toLowerCase(); return l === "bus" || l === "buses" ? "bus" : l.replace(/s$/, ""); };
const surrealWords = (s: SurrealLike) => `${s.element} ${s.behaviour} ${s.scale ?? ""}`;

export function plannedCrowdReading(r: CrowdReading, surreal: readonly SurrealLike[]): { reading: CrowdReading; planned: string[] } {
  const reading = { ...r };
  const planned: string[] = [];
  const by = (re: RegExp) => surreal.find((s) => re.test(surrealWords(s)));
  const forgive = (field: "clones" | "mergedBodies" | "intersecting" | "extraLimbs" | "smearedFaces", re: RegExp) => {
    const s = by(re);
    if (!s || !reading[field]) return;
    planned.push(`${field} ${reading[field]}: planned surreal element (${s.element.trim()}: ${s.behaviour.trim()})`);
    reading[field] = 0;
  };
  forgive("clones", SURREAL_CLONES);
  forgive("mergedBodies", SURREAL_THROUGH);
  forgive("intersecting", SURREAL_THROUGH);
  forgive("extraLimbs", SURREAL_LIMBS);
  forgive("smearedFaces", SURREAL_FACES);
  return { reading, planned };
}

export function plannedTrafficReading(r: TrafficReading, surreal: readonly SurrealLike[]): { reading: TrafficReading; planned: string[] } {
  const nouns = new Set(surreal.flatMap((s) => (surrealWords(s).match(VEHICLE) ?? []).map(singular)));
  if (!nouns.size) return { reading: r, planned: [] };
  const theirs = (v: string) => (v.match(VEHICLE) ?? []).some((w) => nouns.has(singular(w)));
  const out = r.vehicles.filter(theirs);
  if (!out.length) return { reading: r, planned: [] };
  const moving = Math.max(0, r.movingVehicles - out.length);
  const reading: TrafficReading = { ...r, vehicles: r.vehicles.filter((v) => !theirs(v)), movingVehicles: moving, ...(moving === 0 ? { drivingSide: "none" as const } : {}) };
  return { reading, planned: out.map((v) => `vehicle "${v}": planned surreal element`) };
}
