#!/usr/bin/env node
/**
 * Is anything live? (Shayan, 2026-11-22: three API restarts broke a running A/B.)
 *   pnpm busy           prints live work; exit 1 if any
 *   pnpm build:safe     builds the packages ONLY when nothing is live (a rebuild restarts the API and worker)
 * Live = jobs queued/running created in the last 12 h (older ones are stale leftovers), or a golden /
 * regression runner process. Edits under apps/api/src or apps/worker/src restart those servers too:
 * run `pnpm busy` before touching them.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
for (const line of existsSync(join(ROOT, ".env")) ? readFileSync(join(ROOT, ".env"), "utf8").split("\n") : []) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/\s+#.*$/, "").replace(/^"|"$/g, "");
}

function liveJobs() {
  const sql = `select j.kind || ' ' || j.status || ' ' || p.title || ' (' || to_char(j."createdAt", 'HH24:MI') || ' UTC)' from "Job" j join "Project" p on p.id = j."projectId" where j.status in ('queued','running') and j."createdAt" > now() - interval '12 hours' order by j."createdAt"`;
  try {
    return execFileSync("psql", [process.env.DATABASE_URL, "-At", "-c", sql], { encoding: "utf8" }).split("\n").filter(Boolean);
  } catch (e) {
    return [`(could not read jobs: ${String(e.message).split("\n")[0].replace(/postgres(ql)?:\/\/[^@\s]*@/g, "postgresql://***@")})`];
  }
}

function liveRunners() {
  const out = spawnSync("pgrep", ["-fl", "golden/golden.ts|ridge_regression.mjs|rerun9.sh|gallery_kf.sh"], { encoding: "utf8" }).stdout ?? "";
  return out.split("\n").filter((l) => l && !l.includes("pgrep")).map((l) => l.slice(0, 120));
}

const jobs = liveJobs(), runners = liveRunners();
const busy = jobs.length + runners.length > 0;
if (busy) {
  console.log(`BUSY: ${jobs.length} live job(s), ${runners.length} runner process(es)`);
  for (const j of jobs.slice(0, 10)) console.log(`  job ${j}`);
  for (const r of runners) console.log(`  run ${r}`);
} else console.log("idle: no live jobs or runners");

if (process.argv.includes("--build")) {
  if (busy) {
    console.log("refusing to rebuild while work is live (a rebuild restarts the API and the worker)");
    process.exit(1);
  }
  const r = spawnSync("pnpm", ["build:packages"], { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32" });
  process.exit(r.status ?? 1);
}
process.exit(busy ? 1 : 0);
