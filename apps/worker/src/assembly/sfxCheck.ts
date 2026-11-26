import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { HIT_KINDS } from "@frameloop/shared";
import { AMBIENCE, AMBIENCE_KEYS, ambienceDir } from "./ambience";
import { HIT_BANK, HIT_LAYERS, SFX, SFX_KEYS, sfxDir } from "./sfx";
import { loadSfxLibrary, type SfxLibrary } from "./sfxLibrary";

const run = promisify(execFile);

/**
 * Gap #16: the hand-added sound library, checked before a film uses it (`pnpm sfx:check`). Reads the manifest
 * (`<SFX_DIR>/manifest.json`, sfxLibrary.ts) and the folders, downloads nothing, and reports:
 *   - rejected manifest entries (missing file, unlicensed: a licence other than CC0-1.0 / sonniss-gdc, a Sonniss file
 *     without "noTraining": true, outside SFX_DIR, not WAV/FLAC) -> errors, the command exits 1;
 *   - audio files on disk that no manifest entry (or code table) lists -> warnings: they are never used;
 *   - what each sound slot uses today: a file or the synth / pink-noise fallback (accents, hit kinds x layers, ambience);
 *   - with probing (ffprobe, local): files that are not 48 kHz, ambience beds shorter than 30 s -> warnings.
 * Pure apart from the file reads (injectable) and the optional probe.
 */
export interface SfxCheckReport {
  sfxDir: string;
  ambienceDir: string;
  manifest: { path: string; found: boolean };
  errors: string[];
  warnings: string[];
  /** slot -> where its sound comes from ("file <path>" | "synth" | "pink room tone" ...) */
  slots: { slot: string; from: string }[];
}

export interface CheckFs {
  exists: (p: string) => boolean;
  read: (p: string) => string;
  /** every file under a folder (absolute paths); [] when the folder is missing */
  list: (dir: string) => string[];
}
export const nodeFs: CheckFs = {
  exists: existsSync,
  read: (p) => readFileSync(p, "utf8"),
  list: (dir) => {
    const out: string[] = [];
    const walk = (d: string) => { for (const n of readdirSync(d)) { const f = join(d, n); if (statSync(f).isDirectory()) walk(f); else out.push(f); } };
    if (existsSync(dir)) walk(dir);
    return out;
  },
};

const AUDIO = /\.(wav|flac|mp3|ogg|aiff?|m4a)$/i;

export function sfxLibraryReport(env: NodeJS.ProcessEnv, fs: CheckFs = nodeFs, lib: SfxLibrary = loadSfxLibrary(env, fs)): SfxCheckReport {
  const dir = sfxDir(env), aDir = ambienceDir(env);
  const errors: string[] = [], warnings: string[] = [];
  const found = fs.exists(lib.manifest);
  for (const r of lib.rejected) errors.push(`rejected: ${r.file}: ${r.why}`);
  // files nobody lists (manifest, or the code tables with a recorded source) are never used
  const listed = new Set<string>([
    ...lib.accents.map((a) => resolve(dir, a.file)), ...lib.hits.map((h) => resolve(dir, h.file)), ...lib.ambience.map((a) => resolve(a.file)),
    ...SFX.filter((x) => x.source).map((x) => resolve(dir, x.file)), ...HIT_BANK.filter((x) => x.source).map((x) => resolve(dir, x.file)),
    ...AMBIENCE.filter((x) => x.source).map((x) => resolve(aDir, x.file)),
  ]);
  const rejectedFiles = new Set(lib.rejected.map((r) => resolve(dir, r.file)));
  for (const f of [...new Set([...fs.list(dir), ...fs.list(aDir)])].filter((f) => AUDIO.test(f)).sort()) {
    const abs = resolve(f);
    if (listed.has(abs) || rejectedFiles.has(abs)) continue;
    const inAmb = !relative(aDir, abs).startsWith("..");
    const code = inAmb ? AMBIENCE.find((x) => resolve(aDir, x.file) === abs) : SFX.find((x) => resolve(dir, x.file) === abs);
    warnings.push(code ? `not used: ${abs} has no source recorded (${inAmb ? "ambience.ts" : "sfx.ts"} entry "${code.key}", or add a manifest entry with its source)` : `not used: ${abs} is in no manifest entry (add one with "use", its key / kind + layer and its source)`);
  }
  const slots: SfxCheckReport["slots"] = [];
  for (const k of SFX_KEYS) {
    const a = lib.accents.find((x) => x.key === k);
    const code = SFX.find((x) => x.key === k)!;
    slots.push({ slot: `accent:${k}`, from: a ? `file ${resolve(dir, a.file)}` : code.source && fs.exists(join(dir, code.file)) ? `file ${join(dir, code.file)}` : "synth" });
  }
  const bank = [...HIT_BANK.filter((e) => e.source && fs.exists(join(dir, e.file))), ...lib.hits];
  for (const kind of [...HIT_KINDS, "any"] as const) for (const layer of HIT_LAYERS) {
    const own = bank.filter((e) => e.kind === kind && e.layer === layer).length;
    if (kind === "any" && !own) continue;
    const any = bank.filter((e) => e.kind === "any" && e.layer === layer).length;
    slots.push({ slot: `hit:${kind}:${layer}`, from: own ? `${own} file${own > 1 ? "s" : ""}` : any && kind !== "any" ? `${any} shared ("any") file${any > 1 ? "s" : ""}` : "synth" });
  }
  for (const k of AMBIENCE_KEYS) {
    const l = lib.ambience.find((x) => x.key === k);
    const code = AMBIENCE.find((x) => x.key === k)!;
    const codeFile = join(aDir, code.file);
    const from = l ? `file ${l.file}` : code.source && fs.exists(codeFile) ? `file ${codeFile}` : env.AMBIENCE_FALLBACK === "silence" ? "silence (AMBIENCE_FALLBACK=silence)" : "pink room tone (-40 dB)";
    slots.push({ slot: `ambience:${k}`, from });
  }
  if (!found) warnings.push(`no manifest at ${lib.manifest}: every accent and hit is the synth, every bed the room-tone fallback (docs/SOUND.md "Adding sound files by hand")`);
  return { sfxDir: dir, ambienceDir: aDir, manifest: { path: lib.manifest, found }, errors, warnings, slots };
}

/** ffprobe each used file: sample rate (48 kHz expected) and, for ambience beds, length (>= 30 s). Warnings only. */
export async function probeWarnings(report: SfxCheckReport): Promise<string[]> {
  const out: string[] = [];
  for (const s of report.slots) {
    if (!s.from.startsWith("file ")) continue;
    const f = s.from.slice(5);
    try {
      const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=sample_rate,channels:format=duration", "-of", "json", f]);
      const j = JSON.parse(stdout) as { streams?: { sample_rate?: string; channels?: number }[]; format?: { duration?: string } };
      const rate = Number(j.streams?.[0]?.sample_rate), dur = Number(j.format?.duration);
      if (rate !== 48000) out.push(`${s.slot}: ${f} is ${rate || "?"} Hz (48 kHz expected: it is resampled, check it still sounds right)`);
      if (s.slot.startsWith("ambience:") && !(dur >= 30)) out.push(`${s.slot}: ${f} is ${dur.toFixed(1)} s (beds loop; >= 30 s with a clean loop point avoids an audible repeat)`);
    } catch (err) {
      out.push(`${s.slot}: ${f} could not be read by ffprobe (${(err as Error).message.split("\n")[0]!.slice(0, 120)})`);
    }
  }
  return out;
}

/** The report as plain lines (the CLI prints these). Pure. */
export function formatReport(r: SfxCheckReport): string[] {
  return [
    `SFX_DIR ${r.sfxDir}${sep}`, `AMBIENCE_DIR ${r.ambienceDir}${sep}`, `manifest ${r.manifest.path} (${r.manifest.found ? "found" : "missing"})`, "",
    ...r.slots.map((s) => `  ${s.slot.padEnd(28)} ${s.from}`), "",
    ...r.errors.map((e) => `ERROR   ${e}`), ...r.warnings.map((w) => `WARNING ${w}`),
    `${r.errors.length} error${r.errors.length === 1 ? "" : "s"}, ${r.warnings.length} warning${r.warnings.length === 1 ? "" : "s"}`,
  ];
}
