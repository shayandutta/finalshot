/** SFX library loader (sfxLibrary.ts): a manifest of hand-dropped files in a temp SFX_DIR (placeholder bytes, $0). */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveHit, resolveSfx, type HitCue } from "./sfx";
import { loadSfxLibrary, withAccents } from "./sfxLibrary";

let dir = "";
const env = () => ({ SFX_DIR: dir });
const src = (licence: "CC0-1.0" | "sonniss-gdc" = "sonniss-gdc") => ({ pack: "Sonniss GDC 2026", licence, checkedOn: "2026-11-25" });
const cue: HitCue = { layer: "transient", kind: "punch", shotId: "a", contactSec: 1.2, startSec: 1.2, durSec: 0.3, gainDb: -6, hero: false, why: "t" };
const manifest = (entries: unknown[]) => writeFile(join(dir, "manifest.json"), JSON.stringify({ version: 1, entries }));

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "fl-sfxlib-"));
  await mkdir(join(dir, "hits", "punch"), { recursive: true });
  for (const f of ["hits/punch/transient_01.wav", "hits/punch/transient_02.wav", "whoosh_a.flac", "impact.mp3"]) await writeFile(join(dir, f), "RIFF");
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("SFX library manifest", () => {
  it("no manifest = an empty library: every sound stays the synth (today's films unchanged)", async () => {
    const lib = loadSfxLibrary({ SFX_DIR: join(dir, "nothing-here") });
    expect(lib).toMatchObject({ accents: [], hits: [], rejected: [] });
    expect(resolveHit(cue, "seed", env(), undefined, lib.hits).kind).toBe("synth");
    expect(resolveSfx("whoosh", 0.4, env(), undefined, withAccents(lib)).kind).toBe("synth");
  });

  it("valid entries become hit banks and accent overrides; the resolvers then use the files", async () => {
    await manifest([
      { use: "hit", file: "hits/punch/transient_01.wav", kind: "punch", layer: "transient", gainDb: -2, source: src(), noTraining: true },
      { use: "hit", file: "hits/punch/transient_02.wav", kind: "punch", layer: "transient", source: src("CC0-1.0") },
      { use: "accent", key: "whoosh", file: "whoosh_a.flac", gainDb: -18, source: { ...src("CC0-1.0"), url: "https://example.org/whoosh" } },
    ]);
    const lib = loadSfxLibrary(env());
    expect(lib.rejected).toEqual([]);
    expect(lib.hits).toHaveLength(2);
    expect(lib.accents).toEqual([expect.objectContaining({ key: "whoosh", file: "whoosh_a.flac", gainDb: -18 })]);
    const hit = resolveHit(cue, "seed", env(), undefined, lib.hits);
    expect(hit.kind).toBe("file");
    expect(hit.kind === "file" && hit.path.startsWith(join(dir, "hits", "punch"))).toBe(true);
    expect(resolveHit(cue, "seed", env(), undefined, lib.hits)).toEqual(hit); // same film, same sound
    const w = resolveSfx("whoosh", 0.4, env(), undefined, withAccents(lib));
    expect(w).toEqual({ key: "whoosh", kind: "file", path: join(dir, "whoosh_a.flac"), gainDb: -18 });
    expect(resolveSfx("impact", 0.6, env(), undefined, withAccents(lib)).kind).toBe("synth"); // not in the manifest
  });

  it("rejects, with the reason: Sonniss without the no-training mark, unknown licences, missing / outside / non-WAV files, bad shapes", async () => {
    await manifest([
      { use: "hit", file: "hits/punch/transient_01.wav", kind: "punch", layer: "transient", source: src() },
      { use: "hit", file: "hits/punch/transient_01.wav", kind: "punch", layer: "transient", source: { ...src(), licence: "CC-BY-NC" } },
      { use: "hit", file: "hits/punch/missing.wav", kind: "punch", layer: "transient", source: src("CC0-1.0") },
      { use: "hit", file: "../escape.wav", kind: "punch", layer: "transient", source: src("CC0-1.0") },
      { use: "accent", key: "impact", file: "impact.mp3", source: src("CC0-1.0") },
      { use: "hit", file: "hits/punch/transient_02.wav", kind: "punch", source: src("CC0-1.0") },
      { use: "accent", key: "whoosh", file: "whoosh_a.flac", source: { pack: "x", licence: "CC0-1.0", checkedOn: "yesterday" } },
    ]);
    const lib = loadSfxLibrary(env());
    expect(lib.hits).toEqual([]);
    expect(lib.accents).toEqual([]);
    const why = lib.rejected.map((r) => r.why);
    expect(why[0]).toMatch(/noTraining/);
    expect(why[1]).toMatch(/invalid entry: source\.licence/);
    expect(why[2]).toMatch(/not on disk/);
    expect(why[3]).toMatch(/inside/);
    expect(why[4]).toMatch(/WAV or FLAC/);
    expect(why[5]).toMatch(/kind and layer/);
    expect(why[6]).toMatch(/checkedOn/);
  });

  it("a broken manifest file is reported, never thrown", async () => {
    await writeFile(join(dir, "manifest.json"), "{ not json");
    const lib = loadSfxLibrary(env());
    expect(lib.rejected[0]!.why).toMatch(/not JSON/);
    await writeFile(join(dir, "manifest.json"), JSON.stringify([1, 2]));
    expect(loadSfxLibrary(env()).rejected[0]!.why).toMatch(/entries/);
  });
});
