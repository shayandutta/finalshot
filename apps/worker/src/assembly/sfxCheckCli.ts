/**
 * `pnpm sfx:check` (gap #16): checks the hand-added sound files against the manifest; downloads nothing, $0.
 * Reads SFX_DIR / SFX_MANIFEST / AMBIENCE_DIR from the environment (defaults: <repo>/assets/sfx, <repo>/assets/ambience,
 * the same folders the worker reads). `--no-probe` skips ffprobe. Exit 1 when a manifest entry is rejected (missing,
 * unlicensed, outside SFX_DIR, not WAV/FLAC ...).
 */
import { formatReport, probeWarnings, sfxLibraryReport } from "./sfxCheck";

async function main() {
  const report = sfxLibraryReport(process.env);
  if (!process.argv.includes("--no-probe")) report.warnings.push(...(await probeWarnings(report)));
  for (const line of formatReport(report)) console.log(line);
  process.exitCode = report.errors.length ? 1 : 0;
}

void main();
