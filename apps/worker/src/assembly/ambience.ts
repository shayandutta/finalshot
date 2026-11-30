import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * Part 5 ambience: one CC0 bed per place, picked from the place's words. Nothing is downloaded by code (CLAUDE.md:
 * media is added by hand). The owner puts each file in AMBIENCE_DIR (default <repo>/assets/ambience, git-ignored) under
 * the name below and fills its `source` (the file's own page, where CC0 1.0 was read, and the date). A bed whose
 * source is not recorded is NEVER used, even when the file is there: the film gets the fallback (a quiet ffmpeg
 * pink-noise room tone, or silence with AMBIENCE_FALLBACK=silence). docs/SOUND.md has the steps.
 */
export const AMBIENCE_KEYS = ["rain_street", "wind_desert", "forest_birds", "sea_waves", "snow_wind", "room_tone", "city_night", "field_wind"] as const;
export type AmbienceKey = (typeof AMBIENCE_KEYS)[number];

export interface AmbienceEntry {
  key: AmbienceKey;
  /** file name inside AMBIENCE_DIR (WAV/FLAC, 48 kHz stereo, >= 30 s, loops cleanly) */
  file: string;
  /** whole-word keywords in the place's name/description (lower case); checked in AMBIENCE order, first hit wins */
  keywords: string[];
  /** mix level of this bed under the film, dB (beds differ in loudness; tune after listening) */
  gainDb: number;
  /** CC0 provenance, filled by hand: null = not cleared, the bed is not used */
  source: { url: string; licence: "CC0-1.0" | "sonniss-gdc"; checkedOn: string } | null;
  /** gap #16: set when the bed comes from the SFX library manifest (file is then an absolute path) */
  library?: { pack: string };
}

export const AMBIENCE: readonly AmbienceEntry[] = [
  { key: "rain_street", file: "rain_street.flac", keywords: ["rain", "rainy", "drizzle", "storm", "downpour", "umbrella", "wet street"], gainDb: -24, source: null },
  { key: "snow_wind", file: "snow_wind.flac", keywords: ["snow", "snowy", "blizzard", "ice", "icy", "glacier", "frozen", "arctic", "winter pass"], gainDb: -26, source: null },
  { key: "sea_waves", file: "sea_waves.flac", keywords: ["sea", "ocean", "beach", "shore", "coast", "waves", "cliff", "harbour", "harbor", "pier", "bay", "lighthouse"], gainDb: -24, source: null },
  { key: "wind_desert", file: "wind_desert.flac", keywords: ["desert", "dune", "dunes", "sand", "salt flat", "canyon", "mesa", "thar", "sahara"], gainDb: -26, source: null },
  { key: "forest_birds", file: "forest_birds.flac", keywords: ["forest", "woods", "woodland", "jungle", "pine", "grove", "garden", "park", "trees", "orchard"], gainDb: -26, source: null },
  { key: "city_night", file: "city_night.flac", keywords: ["city", "street", "alley", "market", "station", "traffic", "rooftop", "neon", "downtown", "bazaar", "crossing"], gainDb: -26, source: null },
  { key: "field_wind", file: "field_wind.flac", keywords: ["field", "meadow", "hill", "hills", "ridge", "mountain", "valley", "plain", "prairie", "farm", "steppe", "lake", "river"], gainDb: -28, source: null },
  { key: "room_tone", file: "room_tone.flac", keywords: ["room", "kitchen", "bedroom", "house", "home", "apartment", "office", "library", "studio", "shop", "cafe", "interior", "hall", "corridor"], gainDb: -32, source: null },
];

/** The place's bed: the first entry whose keyword appears as whole words; an interior with no hit = room tone, else field wind. */
export function ambienceKeyFor(place: { name?: string; description?: string; interior?: boolean } | null | undefined): AmbienceKey {
  if (!place) return "room_tone";
  const text = ` ${`${place.name ?? ""} ${place.description ?? ""}`.toLowerCase().replace(/[^a-z]+/g, " ")} `;
  // rain and snow describe the weather in any place: they win over the place type; an interior is a room unless it rains on it
  for (const e of AMBIENCE) {
    if (place.interior && e.key !== "room_tone" && e.key !== "rain_street") continue;
    if (e.keywords.some((k) => text.includes(` ${k} `))) return e.key;
  }
  return place.interior ? "room_tone" : "field_wind";
}

/**
 * The repo root: the folder holding pnpm-workspace.yaml, found upward from `from` (else `from`). Gap #16: the worker
 * runs inside apps/worker (pnpm -r dev), so a cwd-relative default looked in apps/worker/assets/, not the documented
 * <repo>/assets/ where the files are dropped by hand.
 */
export function repoRoot(from = process.cwd(), exists: (p: string) => boolean = existsSync): string {
  for (let d = resolve(from); ; d = dirname(d)) {
    if (exists(join(d, "pnpm-workspace.yaml"))) return d;
    if (dirname(d) === d) return resolve(from);
  }
}

export const ambienceDir = (env: NodeJS.ProcessEnv) => resolve(env.AMBIENCE_DIR ?? join(repoRoot(), "assets", "ambience"));

export type AmbienceSource = { key: AmbienceKey; kind: "file"; path: string; gainDb: number } | { key: AmbienceKey; kind: "pink" | "silence"; gainDb: number; reason: string };

/**
 * Where a bed comes from: the SFX library manifest's bed for this key (gap #16: checked by sfxLibrary.ts, file on disk),
 * else the CC0 file in AMBIENCE_DIR when it is there AND its source is recorded, else the fallback (with why).
 */
export function resolveAmbience(key: AmbienceKey, env: NodeJS.ProcessEnv, exists: (p: string) => boolean = existsSync, manifest: readonly AmbienceEntry[] = AMBIENCE, library: readonly AmbienceEntry[] = []): AmbienceSource {
  const lib = library.find((x) => x.key === key && x.source && exists(x.file));
  if (lib) return { key, kind: "file", path: lib.file, gainDb: lib.gainDb };
  const e = manifest.find((x) => x.key === key)!;
  const path = join(ambienceDir(env), e.file);
  const fallback = env.AMBIENCE_FALLBACK === "silence" ? "silence" : "pink";
  if (!exists(path)) return { key, kind: fallback, gainDb: PINK_GAIN_DB, reason: `${e.file} not in ${ambienceDir(env)}` };
  if (!e.source) return { key, kind: fallback, gainDb: PINK_GAIN_DB, reason: `${e.file} has no CC0 source recorded in ambience.ts: not used` };
  return { key, kind: "file", path, gainDb: e.gainDb };
}

/** The fallback room tone: pink noise, low-passed, very quiet (only there so cuts never drop to digital silence). */
export const PINK_GAIN_DB = -40;
export const PINK_NOISE = "anoisesrc=color=pink:sample_rate=48000:amplitude=0.5:seed=7,lowpass=f=1800,highpass=f=60,aformat=sample_fmts=fltp:channel_layouts=stereo";
