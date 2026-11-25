/**
 * The place-pack registry (docs/WORKFLOWS_PLAN.md §4d). Hand-written gold packs live here; Phase 6c adds generated packs
 * (placeResearch) for any other place, and a hand-written pack always wins. All pure.
 */
import { TOKYO } from "./tokyo";
import { PlacePackSchema, type PlacePack, type PlaceType } from "./types";

export * from "./types";
export { TOKYO } from "./tokyo";

/** The hand-written packs (later: paris, mumbai, nyc). Validated at load so a typo in a pack fails the tests, not a run. */
export const PLACE_PACKS: readonly PlacePack[] = [PlacePackSchema.parse(TOKYO)];

const has = (text: string, word: string) => new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text);

/** The hand-written pack the user's words name ("busy streets of Tokyo" -> Tokyo), else undefined. */
export function findPlacePack(text: string, packs: readonly PlacePack[] = PLACE_PACKS): PlacePack | undefined {
  return packs.find((p) => p.keywords.some((k) => has(text, k)));
}

/** The pack's place type the words point to (most keyword hits; ties keep the pack's order), else its first. */
export function pickPlaceType(pack: PlacePack, text: string): PlaceType {
  let best = pack.placeTypes[0]!, score = 0;
  for (const t of pack.placeTypes) {
    const s = t.keywords.filter((k) => has(text, k)).length;
    if (s > score) { best = t; score = s; }
  }
  return best;
}

/** The pack's weather variant the words ask for ("in the rain" -> rain), else undefined. */
export function pickWeather(pack: PlacePack, text: string): PlacePack["weatherVariants"][number] | undefined {
  return pack.weatherVariants.find((w) => has(text, w.id) || (w.id === "rain" && /\b(?:rain(?:y|ing)?|wet)\b/i.test(text)));
}

/**
 * The planner's brief for world B (transitionBlock): the picked place type's fingerprint, the other types it may use for
 * later shots, and the realism rules (traffic side, signage, crowd, light, furniture, camera, what must not appear).
 */
export function placePackBrief(pack: PlacePack, text: string): string {
  const type = pickPlaceType(pack, text);
  const weather = pickWeather(pack, text);
  const others = pack.placeTypes.filter((t) => t.id !== type.id).map((t) => t.name);
  return [
    `WORLD B PLACE PACK: ${pack.name}. Main place: ${type.fingerprint}.${type.light ? ` Light: ${type.light}.` : ""}${weather ? ` Weather: ${weather.text}.` : ""}${type.revealShot ? ` The reveal: ${type.revealShot}.` : ""}`,
    ...(others.length ? [`Other places of this city for later shots, only if the story moves: ${others.join("; ")}.`] : []),
    `Realism rules (every world-B shot and location "description" follows them):`,
    ...(pack.traffic.side ? [`- Traffic drives on the ${pack.traffic.side.toUpperCase()}; vehicles: ${pack.traffic.vehicles.join(", ")}.${pack.traffic.rules.length ? ` ${pack.traffic.rules.join("; ")}.` : ""}`] : [`- No road traffic here.`]),
    `- Signs: ${pack.signage.script}; generic words only (${pack.signage.words.join(", ")}). ${pack.signage.rules.join("; ")}.`,
    `- Crowd: ${pack.crowd.who}. ${pack.crowd.movement}. Clothing: ${pack.crowd.clothing}.`,
    `- Light: ${pack.light.join("; ")}.`,
    `- Street details: ${pack.streetFurniture.join(", ")}.`,
    `- Camera: ${pack.camera.join("; ")}.`,
    `- Never: ${pack.negatives.join("; ")}.`,
  ].join("\n");
}
