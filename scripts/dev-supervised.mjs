#!/usr/bin/env node
/**
 * pnpm dev:supervised — like `pnpm dev`, but one crashed process never stops the others.
 * Builds the packages once, then runs api, worker and web side by side; any of them that exits
 * is restarted after a short back-off (longer if it keeps crashing). Ctrl+C stops everything.
 * Logs are prefixed [api] / [worker] / [web].
 */
import { spawn, spawnSync } from "node:child_process";

const APPS = ["api", "worker", "web"];
const COLORS = { api: "\x1b[36m", worker: "\x1b[35m", web: "\x1b[32m" };
let stopping = false;
const children = new Map();

console.log("building packages…");
const build = spawnSync("pnpm", ["build:packages"], { stdio: "inherit" });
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
  const child = spawn("pnpm", ["--filter", `@frameloop/${app}`, "dev"], { stdio: ["ignore", "pipe", "pipe"], env: process.env });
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

for (const app of APPS) start(app);

const stop = () => {
  stopping = true;
  for (const c of children.values()) c.kill("SIGTERM");
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
