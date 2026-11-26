/** Gap #16: the hand-added sound library check (sfxCheck.ts) and ambience beds from the manifest. Temp folders, $0. */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ambienceDir, repoRoot, resolveAmbience } from "./ambience";
import { sfxDir } from "./sfx";
import { formatReport, probeWarnings, sfxLibraryReport } from "./sfxCheck";
import { loadSfxLibrary } from "./sfxLibrary";

const run = promisify(execFile);
let dir = "", amb = "";
const env = () => ({ SFX_DIR: dir, AMBIENCE_DIR: amb });
const src = (licence: string = "CC0-1.0") => ({ pack: "Hand-picked CC0 files", licence, url: "https://example.org/file", checkedOn: "2026-11-26" });
const manifest = (entries: unknown[]) => writeFile(join(dir, "manifest.json"), JSON.stringify({ version: 1, entries }));

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "fl-sfxcheck-"));
  amb = await mkdtemp(join(tmpdir(), "fl-ambcheck-"));
  await mkdir(join(dir, "hits", "punch"), { recursive: true });
  await mkdir(join(dir, "ambience"), { recursive: true });
  // real audio for the probe: a 2 s 44.1 kHz "bed" (too short, wrong rate) and a 48 kHz whoosh; the rest placeholders
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=color=pink:sample_rate=44100:amplitude=0.1:d=2", join(dir, "ambience", "rain.flac")]);
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=color=white:sample_rate=48000:amplitude=0.1:d=0.4", join(dir, "whoosh_a.wav")]);
  for (const f of ["hits/punch/transient_01.wav", "hits/punch/body_01.wav", "stray.wav", "loud.mp3"]) await writeFile(join(dir, f), "RIFF");
  await writeFile(join(amb, "room_tone.flac"), "fLaC"); // in AMBIENCE_DIR, but ambience.ts has no source for it
});
afterAll(async () => { await rm(dir, { recursive: true, force: true }); await rm(amb, { recursive: true, force: true }); });

describe("the default folders are the repo's assets/, wherever the worker runs from", () => {
  it("finds the repo root upward (pnpm-workspace.yaml), so apps/worker reads <repo>/assets/sfx", () => {
    const root = repoRoot(process.cwd());
    expect(repoRoot(join(root, "apps", "worker", "src"))).toBe(root);
    expect(sfxDir({})).toBe(resolve(root, "assets", "sfx"));
    expect(ambienceDir({})).toBe(resolve(root, "assets", "ambience"));
    expect(repoRoot("/x/y", () => false)).toBe(resolve("/x/y"));
  });
});

describe("ambience beds from the manifest (no code edit)", () => {
  it("a licensed bed on disk replaces the room-tone fallback; a rejected one does not", async () => {
    await manifest([{ use: "ambience", key: "rain_street", file: "ambience/rain.flac", gainDb: -22, source: src() }]);
    const lib = loadSfxLibrary(env());
    expect(lib.rejected).toEqual([]);
    expect(lib.ambience).toEqual([expect.objectContaining({ key: "rain_street", file: resolve(dir, "ambience", "rain.flac"), gainDb: -22, source: expect.objectContaining({ licence: "CC0-1.0" }) })]);
    expect(resolveAmbience("rain_street", env(), undefined, undefined, lib.ambience)).toEqual({ key: "rain_street", kind: "file", path: resolve(dir, "ambience", "rain.flac"), gainDb: -22 });
    expect(resolveAmbience("sea_waves", env(), undefined, undefined, lib.ambience).kind).toBe("pink");
    await manifest([{ use: "ambience", key: "thunder", file: "ambience/rain.flac", source: src() }]);
    expect(loadSfxLibrary(env()).rejected[0]!.why).toMatch(/invalid entry|needs key/);
  });
});

describe("sfx:check report", () => {
  it("errors for unlicensed / missing / no-training-flag entries; warnings for files nobody lists; what each slot uses", async () => {
    await manifest([
      { use: "accent", key: "whoosh", file: "whoosh_a.wav", source: src() },
      { use: "hit", kind: "punch", layer: "transient", file: "hits/punch/transient_01.wav", source: src("sonniss-gdc"), noTraining: true },
      { use: "hit", kind: "punch", layer: "body", file: "hits/punch/body_01.wav", source: src("sonniss-gdc") }, // no noTraining
      { use: "hit", kind: "punch", layer: "tail", file: "hits/punch/tail_01.wav", source: src() }, // not on disk
      { use: "accent", key: "impact", file: "loud.mp3", source: src("CC-BY-4.0") }, // unlicensed
      { use: "ambience", key: "rain_street", file: "ambience/rain.flac", source: src() },
    ]);
    const r = sfxLibraryReport(env());
    expect(r.manifest.found).toBe(true);
    const errors = r.errors.join("\n");
    expect(r.errors).toHaveLength(3);
    expect(errors).toMatch(/body_01\.wav: Sonniss files need "noTraining": true/);
    expect(errors).toMatch(/tail_01\.wav: not on disk/);
    expect(errors).toMatch(/loud\.mp3: invalid entry: source\.licence/);
    const warnings = r.warnings.join("\n");
    expect(warnings).toMatch(/not used: .*stray\.wav is in no manifest entry/);
    expect(warnings).toMatch(/not used: .*room_tone\.flac has no source recorded \(ambience\.ts entry "room_tone"/);
    const slot = (s: string) => r.slots.find((x) => x.slot === s)?.from;
    expect(slot("accent:whoosh")).toBe(`file ${resolve(dir, "whoosh_a.wav")}`);
    expect(slot("accent:impact")).toBe("synth");
    expect(slot("hit:punch:transient")).toBe("1 file");
    expect(slot("hit:punch:body")).toBe("synth");
    expect(slot("ambience:rain_street")).toBe(`file ${resolve(dir, "ambience", "rain.flac")}`);
    expect(slot("ambience:room_tone")).toBe("pink room tone (-40 dB)");
    expect(formatReport(r).at(-1)).toBe(`3 errors, ${r.warnings.length} warnings`);
  });
  it("no manifest: no errors, one warning, everything on the fallbacks", () => {
    const r = sfxLibraryReport({ SFX_DIR: join(dir, "nothing"), AMBIENCE_DIR: join(amb, "nothing") });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([expect.stringMatching(/^no manifest at /)]);
    expect(r.slots.every((s) => s.from === "synth" || s.from.startsWith("pink"))).toBe(true);
  });
  it("probing (ffprobe): a bed that is too short and not 48 kHz is flagged; a 48 kHz accent is fine", async () => {
    await manifest([{ use: "accent", key: "whoosh", file: "whoosh_a.wav", source: src() }, { use: "ambience", key: "rain_street", file: "ambience/rain.flac", source: src() }]);
    const w = (await probeWarnings(sfxLibraryReport(env()))).join("\n");
    expect(w).toMatch(/ambience:rain_street: .*rain\.flac is 44100 Hz/);
    expect(w).toMatch(/ambience:rain_street: .*rain\.flac is 2\.0 s/);
    expect(w).not.toMatch(/whoosh_a/);
  }, 60_000);
});
