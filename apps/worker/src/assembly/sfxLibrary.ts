import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve, isAbsolute } from "node:path";
import { HIT_KINDS } from "@frameloop/shared";
import { z } from "zod";
import { AMBIENCE, AMBIENCE_KEYS, type AmbienceEntry, type AmbienceKey } from "./ambience";
import { HIT_LAYERS, SFX, SFX_KEYS, sfxDir, type HitBankEntry, type SfxEntry } from "./sfx";

/**
 * SFX library loader (ads gap #5 / #12, docs/SOUND.md): hand-dropped sound files described by ONE manifest,
 * `<SFX_DIR>/manifest.json` (SFX_DIR default <repo>/assets/sfx, git-ignored; or SFX_MANIFEST = its path). Nothing is
 * downloaded by code. Two uses:
 *   - "accent": replaces the synth for a C6 accent key (whoosh / impact / hit),
 *   - "hit": one layer file of a contact hit bank (kind + layer, as HIT_BANK in sfx.ts),
 *   - "ambience" (gap #16): the bed for one place type (key = an AMBIENCE key: rain_street, room_tone, ...), replacing
 *     the pink-noise room tone fallback without editing ambience.ts.
 * Every entry names its source (pack, licence as read on the pack's own page, the date). Licences accepted: CC0-1.0 and
 * "sonniss-gdc" (Sonniss GDC Game Audio Bundle: royalty-free, no attribution, AI/ML TRAINING PROHIBITED); a Sonniss
 * entry must carry `"noTraining": true` (the acknowledgement that the file is never used to train, fine-tune or
 * evaluate a model and never leaves this machine except inside a finished film). An entry that breaks a rule, or whose
 * file is missing or outside SFX_DIR, is rejected with the reason and never used. No manifest / empty = today's synths.
 */
const SourceSchema = z.object({
  pack: z.string().min(1).max(200),
  licence: z.enum(["CC0-1.0", "sonniss-gdc"]),
  url: z.string().max(500).optional(),
  checkedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
// built on first use: sfx.ts and sound.ts import each other, so sfx.ts's lists may not exist yet at module load
const entrySchema = () => z.object({
  use: z.enum(["accent", "hit", "ambience"]),
  file: z.string().min(1).max(300),
  key: z.enum([...SFX_KEYS, ...AMBIENCE_KEYS] as [string, ...string[]]).optional(),
  kind: z.enum([...HIT_KINDS, "any"] as [string, ...string[]]).optional(),
  layer: z.enum(HIT_LAYERS).optional(),
  onsetSec: z.number().min(0).max(10).optional(),
  gainDb: z.number().min(-40).max(12).optional(),
  source: SourceSchema,
  noTraining: z.literal(true).optional(),
});
let entrySchemaMemo: ReturnType<typeof entrySchema> | undefined;
export const SfxManifestSchema = z.object({ version: z.literal(1).optional(), entries: z.array(z.unknown()).max(2000) });
export type SfxManifestEntry = z.infer<ReturnType<typeof entrySchema>>;

export interface SfxLibrary {
  /** where the manifest was looked for */
  manifest: string;
  /** accent overrides (one per key: the first valid entry wins) */
  accents: SfxEntry[];
  /** hit bank entries (added to HIT_BANK) */
  hits: HitBankEntry[];
  /** gap #16: ambience beds by key (file = path inside SFX_DIR; one per key: the first valid entry wins) */
  ambience: AmbienceEntry[];
  /** entries not used, and why */
  rejected: { file: string; why: string }[];
}

export const sfxManifestPath = (env: NodeJS.ProcessEnv) => resolve(env.SFX_MANIFEST ?? join(sfxDir(env), "manifest.json"));

/** Read + check the manifest. Missing = an empty library (no error). Pure apart from the file reads (injectable). */
export function loadSfxLibrary(env: NodeJS.ProcessEnv, fs: { exists: (p: string) => boolean; read: (p: string) => string } = { exists: existsSync, read: (p) => readFileSync(p, "utf8") }): SfxLibrary {
  const manifest = sfxManifestPath(env);
  const lib: SfxLibrary = { manifest, accents: [], hits: [], ambience: [], rejected: [] };
  if (!fs.exists(manifest)) return lib;
  let raw: unknown;
  try { raw = JSON.parse(fs.read(manifest)); } catch (err) { lib.rejected.push({ file: manifest, why: `manifest is not JSON: ${(err as Error).message.slice(0, 120)}` }); return lib; }
  const top = SfxManifestSchema.safeParse(raw);
  if (!top.success) { lib.rejected.push({ file: manifest, why: "manifest needs { entries: [...] }" }); return lib; }
  const dir = sfxDir(env);
  for (const item of top.data.entries) {
    const file = typeof (item as { file?: unknown })?.file === "string" ? (item as { file: string }).file : "?";
    const p = (entrySchemaMemo ??= entrySchema()).safeParse(item);
    if (!p.success) { lib.rejected.push({ file, why: `invalid entry: ${p.error.issues.map((i) => `${i.path.join(".") || "entry"} ${i.message}`).join("; ").slice(0, 200)}` }); continue; }
    const e = p.data;
    const why = entryProblem(e, dir, fs.exists);
    if (why) { lib.rejected.push({ file, why }); continue; }
    const source = { pack: e.source.pack, licence: e.source.licence, checkedOn: e.source.checkedOn, ...(e.source.url ? { url: e.source.url } : {}) };
    if (e.use === "accent") {
      if (lib.accents.some((a) => a.key === e.key)) { lib.rejected.push({ file, why: `a ${e.key} accent is already set by an earlier entry` }); continue; }
      const base = SFX.find((x) => x.key === e.key)!;
      lib.accents.push({ ...base, file: e.file, gainDb: e.gainDb ?? base.gainDb, source });
    } else if (e.use === "ambience") {
      if (lib.ambience.some((a) => a.key === e.key)) { lib.rejected.push({ file, why: `a ${e.key} ambience bed is already set by an earlier entry` }); continue; }
      const base = AMBIENCE.find((x) => x.key === e.key)!;
      lib.ambience.push({ ...base, file: resolve(dir, e.file), gainDb: e.gainDb ?? base.gainDb, source: { url: e.source.url ?? e.source.pack, licence: e.source.licence, checkedOn: e.source.checkedOn }, library: { pack: e.source.pack } });
    } else {
      lib.hits.push({ kind: e.kind as HitBankEntry["kind"], layer: e.layer!, file: e.file, source, ...(e.onsetSec !== undefined ? { onsetSec: e.onsetSec } : {}), ...(e.gainDb !== undefined ? { gainDb: e.gainDb } : {}) });
    }
  }
  return lib;
}

/** Why an entry cannot be used (null = fine). Pure apart from `exists`. */
export function entryProblem(e: SfxManifestEntry, dir: string, exists: (p: string) => boolean): string | null {
  if (e.use === "accent" && !(SFX_KEYS as readonly string[]).includes(e.key ?? "")) return "an accent needs key (whoosh | impact | hit)";
  if (e.use === "ambience" && !(AMBIENCE_KEYS as readonly string[]).includes(e.key ?? "")) return `an ambience bed needs key (${AMBIENCE_KEYS.join(" | ")})`;
  if (e.use === "hit" && (!e.kind || !e.layer)) return "a hit file needs kind and layer";
  if (e.source.licence === "sonniss-gdc" && e.noTraining !== true) return "Sonniss files need \"noTraining\": true (AI/ML training is prohibited by the bundle's licence)";
  const full = resolve(dir, e.file);
  const rel = relative(dir, full);
  if (isAbsolute(e.file) || rel.startsWith("..") || isAbsolute(rel)) return `file must be inside ${dir}`;
  if (!/\.(wav|flac)$/i.test(e.file)) return "WAV or FLAC only";
  if (!exists(full)) return `not on disk: ${full}`;
  return null;
}

/** The accent table with the library's overrides in place (SFX order kept). Pure. */
export function withAccents(lib: Pick<SfxLibrary, "accents">, base: readonly SfxEntry[] = SFX): SfxEntry[] {
  return base.map((b) => lib.accents.find((a) => a.key === b.key) ?? b);
}
