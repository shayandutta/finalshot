#!/usr/bin/env node
/**
 * pnpm dev:supervised — like `pnpm dev`, but one crashed process never stops the others.
 * Builds the packages once, then runs api, worker and web side by side; any of them that exits
 * is restarted after a short back-off (longer if it keeps crashing). Ctrl+C stops everything.
 * Health watchdog: a process that is running but not answering (api /health on 4000, web on 3000)
 * for 20 s is killed with its whole process group and restarted the same way.
 * Logs are prefixed [api] / [worker] / [web].
 */
import { spawn, spawnSync } from "node:child_process";

const APPS = ["api", "worker", "web"];
const COLORS = { api: "\x1b[36m", worker: "\x1b[35m", web: "\x1b[32m" };
const HEALTH = { api: `${process.env.API_URL ?? "http://localhost:4000"}/health`, web: process.env.WEB_URL ?? "http://localhost:3000/" };
const HEALTH_FAIL_MS = 20_000; // down this long -> restart
const STARTUP_GRACE_MS = 120_000; // first compile/boot may take a while before it ever answers
let stopping = false;
const children = new Map();
// Windows: pnpm is pnpm.cmd (needs a shell), there are no process groups (taskkill /T kills the tree instead)
const WIN = process.platform === "win32";

console.log("building packages…");
const build = spawnSync("pnpm", ["build:packages"], { stdio: "inherit", shell: WIN });
if (build.status !== 0) {
  console.error("package build failed; fix it and run again");
  process.exit(1);
}

function prefix(app, chunk) {
  for (const line of chunk.toString().split("\n")) if (line.trim()) process.stdout.write(`${COLORS[app]}[${app}]\x1b[0m ${line}\n`);
}

function start(app, attempt = 0) {
  if (stopping) return;
  const startedAt = Date.now();
  // own process group, so a restart also kills what nest/next started (the hung server itself)
  const child = spawn("pnpm", ["--filter", `@frameloop/${app}`, "dev"], { stdio: ["ignore", "pipe", "pipe"], env: process.env, detached: !WIN, shell: WIN });
  child.startedAt = startedAt;
  children.set(app, child);
  child.stdout.on("data", (c) => prefix(app, c));
  child.stderr.on("data", (c) => prefix(app, c));
  child.on("exit", (code, signal) => {
    children.delete(app);
    if (stopping) return;
    // a process that ran for a while gets a fresh start; one that keeps crashing backs off up to 30s
    const next = Date.now() - startedAt > 60_000 ? 0 : attempt + 1;
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(next, 5));
    prefix(app, `exited (${signal ?? `code ${code}`}); restarting in ${delay / 1000}s`);
    setTimeout(() => start(app, next), delay);
  });
}

function killGroup(child, signal) {
  if (WIN) {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

for (const app of APPS) start(app);

/** Watchdog: running but not answering for HEALTH_FAIL_MS -> kill the group; the exit handler restarts it. */
const health = new Map(); // app -> { up: boolean once answered, failingSince }
async function watch() {
  for (const [app, url] of Object.entries(HEALTH)) {
    const child = children.get(app);
    if (!child || stopping) continue;
    const h = health.get(child) ?? { up: false, failingSince: null };
    health.set(child, h);
    let ok = false;
    try {
      ok = (await fetch(url, { signal: AbortSignal.timeout(4000) })).ok;
    } catch {}
    if (ok) {
      h.up = true;
      h.failingSince = null;
      continue;
    }
    if (!h.up && Date.now() - child.startedAt < STARTUP_GRACE_MS) continue;
    h.failingSince ??= Date.now();
    if (Date.now() - h.failingSince >= HEALTH_FAIL_MS && !h.killed) {
      h.killed = true;
      prefix(app, `not answering on ${url} for ${HEALTH_FAIL_MS / 1000}s; restarting`);
      killGroup(child, "SIGTERM");
      setTimeout(() => { if (children.get(app) === child) killGroup(child, "SIGKILL"); }, 5000).unref();
    }
  }
}
setInterval(() => void watch(), 5000).unref();

const stop = () => {
  stopping = true;
  for (const c of children.values()) killGroup(c, "SIGTERM");
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
