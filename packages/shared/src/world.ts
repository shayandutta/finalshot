import { z } from "zod";
import { isPublicPlace, saysAlone } from "./words";

/**
 * Quality batch 2 (world): the life a real place has around the film's people. Pure helpers shared by the plan, the
 * prompt compiler (location plates, keyframes, Wan and Veo clips) and the judge input builders.
 */

/** A2: how much everyday life a place shows. */
export const LIFE_DENSITIES = ["quiet", "lively", "busy"] as const;
export type LifeDensity = (typeof LIFE_DENSITIES)[number];

/**
 * A2: real-world life per place: a short list of what lives there (pedestrians, cyclists, traffic, parked cars,
 * birds, lit shop windows, market stalls) and its density. items [] = the user asked for an empty place.
 */
export const LifeSchema = z.object({
  items: z.array(z.string().min(1).max(80)).max(8),
  density: z.enum(LIFE_DENSITIES).default("lively"),
});
export type Life = z.infer<typeof LifeSchema>;

/** A2: the default life of a kind of public place (first match wins; general nouns only). */
const LIFE_BY_PLACE: [RegExp, string[]][] = [
  [/\b(?:bus(?:es)?|tram|coach)\b/i, ["seated passengers", "passengers standing and holding the rails", "traffic passing outside the windows"]],
  [/\b(?:train|carriage|subway|metro|underground)\b/i, ["seated passengers", "commuters standing with bags", "the platform or tunnel passing outside the windows"]],
  [/\b(?:station|platform|terminal|airport|concourse)\b/i, ["commuters walking with bags", "people waiting along the platform", "departure boards lit up"]],
  [/\b(?:market|bazaar|stalls?|fair|festival)\b/i, ["shoppers browsing", "vendors at their market stalls", "strings of lights over the stalls"]],
  [/\b(?:caf[eé]s?|coffee shop|restaurant|diner|bar|pub)\b/i, ["customers at the other tables", "a waiter moving between the tables", "steam rising from cups"]],
  [/\b(?:shop|store|mall|boutique)\b/i, ["shoppers browsing", "staff behind the counter", "lit displays"]],
  [/\b(?:beach|pier|harbou?r|promenade|boardwalk)\b/i, ["people strolling in the distance", "gulls wheeling overhead", "boats on the water"]],
  [/\b(?:park|garden)\b/i, ["people strolling along the paths", "a jogger", "a dog walker", "pigeons on the grass"]],
  [/\b(?:square|plaza|piazza)\b/i, ["people crossing the square", "pigeons on the paving", "café tables along the edge"]],
  [/\b(?:streets?|road|avenue|boulevard|alley|sidewalk|pavement|crosswalk|city|downtown|town|neighbou?rhood|intersection)\b/i, ["pedestrians walking past", "a cyclist", "cars and a bus passing", "cars parked along the kerb", "lit shop windows"]],
];
const BUSY = /\b(?:busy|bustling|crowded|packed|rush[- ]hour|teeming|thronged|heaving)\b/i;
const QUIET = /\b(?:quiet|calm|sleepy|hushed|early morning|dawn|late at night|after midnight|small town|village)\b/i;
/** "Nobody here" wording in a place's own text (the planner only writes it when the user asked: D8). */
const NOBODY = /\b(?:deserted|desolate|lifeless|abandoned|empty|vacant|nobody|no one|not a soul|no people|no pedestrians|no traffic)\b/i;

/** A2: is this a place where everyday life belongs (a public place, or one the plan marked "crowd")? Pure. */
export function placeWantsLife(loc: { name: string; description: string; crowd?: boolean }): boolean {
  const text = `${loc.name}. ${loc.description}`;
  if (NOBODY.test(text) || saysAlone(text)) return false;
  return !!loc.crowd || isPublicPlace(text);
}

/** A2: the default life of a place from its own words (kind of place -> items; busy/quiet words -> density). Pure. */
export function defaultLife(loc: { name: string; description: string; crowd?: boolean; light?: string }): Life | undefined {
  if (!placeWantsLife(loc)) return undefined;
  const text = `${loc.name}. ${loc.description}`;
  const items = LIFE_BY_PLACE.find(([re]) => re.test(text))?.[1] ?? ["passers-by going about their day"];
  const density: LifeDensity = BUSY.test(text) ? "busy" : QUIET.test(`${text} ${loc.light ?? ""}`) ? "quiet" : "lively";
  return { items: [...items], density };
}

/**
 * A2: the life a place has: the plan's own (items [] = the user asked for it empty) else the default for a public
 * place (on unless the place's words say empty / deserted). undefined = no life. Pure.
 */
export function placeLife(loc: { name: string; description: string; crowd?: boolean; light?: string; life?: Life }): Life | undefined {
  if (loc.life) return loc.life.items.length ? loc.life : undefined;
  return defaultLife(loc);
}

const trim = (t: string) => t.trim().replace(/[.\s]+$/, "");
const DENSITY_WORDS: Record<LifeDensity, string> = {
  quiet: "a few people about, the place quiet but alive",
  lively: "the everyday life of the place going on around",
  busy: "busy, full of everyday life",
};

/** A2: the keyframe / plate line: what lives in the place, in the background, at its density. */
export function lifeLine(life: Life): string {
  return `Real-world life in the background (${DENSITY_WORDS[life.density]}): ${life.items.map(trim).join(", ")}; ordinary people going about their day, none of them looking at the camera, the main people stay the focus`;
}

/** A2: background motion for the video prompts: the place's life moving (people walking past, cars passing). */
export function lifeMotion(life: Life): string {
  const t = life.items.join(" ").toLowerCase();
  const out: string[] = [];
  if (/\b(?:pedestrian|people|passer|commuter|shopper|customer|walker|stroll|crowd|passenger|vendor|jogger|tourist)/.test(t)) out.push(life.density === "quiet" ? "now and then someone walks past in the background" : "people walk past in the background at an everyday pace");
  if (/\b(?:car|bus|traffic|taxi|van|truck|tram|train|scooter|moped|motorbike)/.test(t)) out.push("cars and traffic pass by behind them");
  if (/\b(?:cyclist|bike|bicycle)/.test(t)) out.push("a cyclist rides through");
  if (/\b(?:bird|pigeon|gull|seagull|sparrow|crow|duck)/.test(t)) out.push("birds hop and take off");
  if (/\b(?:boat|ship|ferry)/.test(t)) out.push("boats drift on the water");
  if (/\b(?:steam|smoke)/.test(t)) out.push("steam curls up");
  if (!out.length) out.push("the place's everyday life moves in the background");
  return `Background life keeps moving: ${out.join("; ")}`;
}

/** A2: what of a place's life moves through a clip (for the clip check: background people / animals come and go). */
export function lifeBackground(life: Life | undefined, crowd?: boolean): { people?: boolean; animals?: boolean } | undefined {
  if (!life && !crowd) return undefined;
  const t = (life?.items ?? []).join(" ").toLowerCase();
  const animals = /\b(?:bird|pigeon|gull|seagull|sparrow|crow|duck|dog|cat|horse)/.test(t);
  return { people: true, ...(animals ? { animals: true } : {}) };
}

/**
 * F (batch 2): a place's ensemble extras: a consistent background cast ("an old man in a flat cap by the window", "a
 * woman in a brown coat reading") carried into every shot there, so the same extras appear across shots.
 */
export const ExtrasSchema = z.array(z.string().min(1).max(160)).max(6);
/** F: the period the film is set in ("1970s", "present day"): wardrobe, vehicles and props of that era. */
export const EraSchema = z.string().min(1).max(60);

/** F: the keyframe / plate line for the extras. */
export function extrasLine(extras: string[]): string {
  return `Background extras, the same people in every shot of this place, each in the same spot and clothes: ${extras.map(trim).join("; ")}; they are background, never the main people`;
}
/** F: the video line for the extras (they stay and keep their small activity). */
export function extrasMotion(extras: string[]): string {
  return `The same background extras stay in their places, each keeping to their small activity: ${extras.map(trim).join("; ")}`;
}
/** F: the period line (every prompt of the film). */
export function eraLine(era: string): string {
  return `Period: ${trim(era)}: every garment, hairstyle, vehicle, sign, shopfront and prop belongs to that era`;
}

/**
 * E (batch 2): a declared surreal element of a shot (the concept's world rule or the script asks for something
 * impossible): what it is, what it does, how big. Compiled with physics wording so it reads as photographed for real.
 */
export const SurrealSchema = z.object({
  element: z.string().min(1).max(120), // "a humpback whale"
  behaviour: z.string().min(1).max(200), // "floats slowly in the sky above her"
  scale: z.string().max(120).optional(), // "huge, 30x her height"
});
export type Surreal = z.infer<typeof SurrealSchema>;
export const SurrealListSchema = z.array(SurrealSchema).max(3);

const surrealWhat = (s: Surreal) => `${trim(s.element)} ${trim(s.behaviour)}${s.scale ? ` (${trim(s.scale)})` : ""}`;
/** E: the physics wording: it is IN the scene (shadows, reflections, the scene's light, haze with distance, real texture). */
export const SURREAL_PHYSICS = "it casts a real shadow on the ground and the things below it and shows in any reflections, it is lit by the scene's own light with a rim of light from the sun or the scene's main light, it is softened by atmospheric perspective and haze with its distance, with photoreal texture and detail, as if photographed for real";
/** E: the keyframe line for one declared surreal element. */
export function surrealLine(s: Surreal): string {
  return `Surreal element, photographed for real: ${surrealWhat(s)}; ${SURREAL_PHYSICS}`;
}
/** E: the video line for one declared surreal element. */
export function surrealMotion(s: Surreal): string {
  return `The surreal element moves as planned: ${surrealWhat(s)}; its shadow and reflections move with it, it stays lit by the scene's light and hazy with distance, photoreal`;
}
/**
 * Gap #17: an impossible thing that HAPPENS during the shot (wings sprout from her back, the box turns into a bird, a
 * door appears in the wall) rather than one that is there from the first frame (a whale floating in the sky). The
 * keyframe is the first instant, BEFORE it happens: the keyframe prompts leave it out and the keyframe gate does not
 * look for it; the video prompt states it as the shot's event. Read from the behaviour's verbs. Pure.
 */
const APPEARS = /\b(?:appears?|appearing|materiali[sz](?:es|ing|e)|sprouts?|sprouting|grows? (?:out of|from|on|in)|growing (?:out of|from)|bursts? (?:out of|from|into|open)|emerges?|emerging|turns? into|turning into|transforms? into|transforming into|morphs? into|morphing into|becomes?|unfolds? (?:from|out of)|springs? (?:up|out of|from)|forms? (?:out of|from)|takes? shape)\b/i;
export const surrealAppears = (s: Pick<Surreal, "behaviour">) => APPEARS.test(s.behaviour);
/** Gap #17: the elements in the frame from its first instant (the keyframe draws and the gate checks only these). */
export const surrealInFrame = <T extends Pick<Surreal, "behaviour">>(list: readonly T[] | undefined): T[] => (list ?? []).filter((s) => !surrealAppears(s));

/**
 * Gap #17: the impossible thing stated plainly for Kling / Seedance (their guides: subject + movement in short, direct
 * sentences; the image already is the scene): "A humpback whale floats slowly in the sky above her, huge; it is real and
 * solid, casting a shadow and lit by the scene's own light". An element that appears during the shot is the shot's
 * event: "Then, impossibly, wings sprout from her back ...". Wan / Veo keep surrealMotion (unchanged). Pure.
 */
export function surrealPlain(s: Surreal): string {
  const el = trim(s.element), what = `${el} ${trim(s.behaviour)}${s.scale ? `, ${trim(s.scale)}` : ""}`;
  const real = "real and solid, casting a shadow and lit by the scene's own light";
  if (surrealAppears(s)) return `Then, impossibly, ${what.charAt(0).toLowerCase()}${what.slice(1)}: it happens for real in front of the camera, ${real}`;
  return `${what.charAt(0).toUpperCase()}${what.slice(1)}; it is ${real}`;
}

/** E: the judge's description of a declared element ("a humpback whale: floats slowly in the sky above her (huge)"). */
export const surrealText = (s: Surreal) => `${trim(s.element)}: ${trim(s.behaviour)}${s.scale ? ` (${trim(s.scale)})` : ""}`;

/**
 * G (batch 2, Shayan 2026-11-23): place fingerprints. Short generic descriptions ("a wet cobblestone street") pull the
 * image model to its default street, so places look the same across films. A location's description must carry
 * concrete specifics: the city or region, the architecture and its era, 2-3 details, weather and time.
 */
const SPECIFIC_WORDS = [
  // architecture, era, materials
  "victorian", "edwardian", "georgian", "art deco", "art nouveau", "brutalist", "baroque", "gothic", "modernist", "soviet", "colonial", "medieval", "ottoman", "tudor", "mid-century", "tenement", "terraced", "townhouse", "row house", "high-rise", "tower block", "pagoda", "minaret", "dome", "arcade", "colonnade", "portico",
  "brick", "red-brick", "sandstone", "limestone", "granite", "marble", "concrete", "timber", "half-timbered", "stucco", "plaster", "terracotta", "azulejo", "tiles", "tiled", "cobbles", "cobbled", "cobblestone", "flagstones", "basalt", "slate", "corrugated", "wrought iron", "cast iron", "glass", "steel",
  // street details
  "tram tracks", "tramlines", "laundry", "washing lines", "neon", "sign", "signs", "signage", "awning", "awnings", "shutters", "balcony", "balconies", "graffiti", "mural", "lamp post", "lampposts", "street lamps", "kiosk", "bollards", "bench", "fountain", "statue", "bridge", "canal", "steps", "stairway", "railings", "fire escape", "billboard", "shopfront", "shopfronts", "market stalls", "lanterns", "bunting", "overhead wires", "power lines", "scooters", "rickshaws", "trams", "taxis", "pharmacy", "bakery", "noodle", "café", "cafe", "newsstand", "phone box", "post box", "bus stop", "zebra crossing", "manhole", "puddles", "gutter", "chimney", "rooftops", "water tower", "satellite dishes", "air conditioners", "window boxes", "geraniums",
  // vegetation, terrain
  "plane trees", "palms", "palm", "bougainvillea", "ivy", "vines", "cypress", "pines", "birch", "oak", "cherry", "moss", "lichen", "heather", "gorse", "dunes", "shale", "scree", "basalt", "fjord", "cliffs", "estuary", "mangrove", "paddy", "terraces", "vineyard", "olive",
  // weather, time, colour
  "rain", "wet", "drizzle", "steam", "fog", "mist", "haze", "snow", "frost", "heat", "dust", "overcast", "sunlit", "dawn", "dusk", "sunset", "sunrise", "noon", "midday", "night", "blue hour", "golden hour", "afternoon", "morning", "evening",
  "ochre", "pastel", "whitewashed", "mustard", "teal", "turquoise", "crimson", "rust", "sage", "pink", "yellow", "blue", "green", "red", "white", "grey", "gray", "black", "golden",
  // language of the signs
  "kanji", "hangul", "cyrillic", "arabic", "devanagari", "portuguese", "italian", "french", "spanish", "german", "greek", "hindi", "japanese", "korean", "chinese", "thai", "turkish", "polish", "dutch",
];
const SPECIFIC_RE = new RegExp(`\\b(?:${[...new Set(SPECIFIC_WORDS)].sort((a, b) => b.length - a.length).map((w) => w.replace(/[-]/g, "[- ]")).join("|")})\\b`, "gi");
const NOT_NAMES = new Set(["The", "A", "An", "Its", "It", "In", "On", "At", "With", "Under", "Over", "And", "Behind", "Beside", "Along", "Across", "Near", "From", "This", "That", "Each", "Every", "One", "Two", "Three", "Light", "Dawn", "Dusk", "Night", "Old", "New", "Steep", "Narrow", "Wide", "Small", "Large", "Busy", "Quiet", "Empty", "Wet", "Dry", "Late", "Early", "Morning", "Evening", "Street", "Market", "City", "Town", "Lane", "Road", "Square", "Park"]);

/** G: the concrete specifics a place's text names (a place name, materials, details, vegetation, weather, colours). Pure. */
export function placeSpecifics(text: string): string[] {
  const hits: { at: number; v: string }[] = [];
  for (const m of text.matchAll(SPECIFIC_RE)) hits.push({ at: m.index ?? 0, v: m[0].toLowerCase().replace(/-/g, " ") });
  // a proper name (a city, district or region: "Lisbon", "Alfama", "the Ruhr"); common sentence starters are not names
  for (const m of text.matchAll(/\b([A-Z][a-zà-ÿ]{2,}(?:[- ][A-Z][a-zà-ÿ]+)*)\b/g)) if (!NOT_NAMES.has(m[1]!) && !SPECIFIC_WORDS.includes(m[1]!.toLowerCase())) hits.push({ at: m.index ?? 0, v: m[1]! });
  return [...new Set(hits.sort((a, b) => a.at - b.at).map((h) => h.v))];
}
/** G: how many specifics a location must name. */
export const MIN_PLACE_SPECIFICS = 3;
/** G: planner repair: a location described too generically (fewer than MIN_PLACE_SPECIFICS concrete specifics). Pure. */
export function checkPlaceFingerprints(list: { locations: { id: string; name: string; description: string }[] }, min = MIN_PLACE_SPECIFICS): string[] {
  const out: string[] = [];
  for (const l of list.locations) {
    const got = placeSpecifics(`${l.name}. ${l.description}`);
    if (got.length < min) out.push(`location ${l.id} ("${l.name}") is described too generically (${got.length ? `only: ${got.join(", ")}` : "no concrete specifics"}): give it a fingerprint in its "description": the city or region, the architecture and its era, 2-3 specific details (tram tracks, laundry lines, a neon pharmacy sign, the stone colour, the language of the signs, the trees), the weather and the time`);
  }
  return out;
}

/**
 * G: anti-repeat across films: short notes of the places in the owner's recent films (name + key specifics), for the
 * planner ("make new places visibly different from these"). Newest first, deduped, at most `max` notes. Pure.
 */
export function pastPlaceNotes(plans: unknown[], max = 10): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const p of plans) {
    const locs = (p as { locations?: { name?: unknown; description?: unknown }[] } | null)?.locations;
    if (!Array.isArray(locs)) continue;
    for (const l of locs) {
      const name = typeof l?.name === "string" ? l.name.trim() : "";
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const specifics = placeSpecifics(`${name}. ${typeof l.description === "string" ? l.description : ""}`).filter((x) => x.toLowerCase() !== key).slice(0, 5);
      out.push(specifics.length ? `${name}: ${specifics.join(", ")}` : name);
      if (out.length >= max) return out;
    }
  }
  return out;
}
