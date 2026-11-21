#!/usr/bin/env node
/**
 * pnpm preflight [--wait] [--log <file>]: is it safe to start a long run? (outage-proofing, 2026-11-21)
 *   1. DNS resolves Modal and the Gemini API
 *   2. the clock is within 5 s of time.apple.com (sntp; a skewed clock gets 403s on signed uploads)
 *   3. the app is up (web :3000, api :4000/health)
 * --wait: if anything fails, check again every 2 min for up to 2 h, logging why each time.
 * Exit 0 = all good, 1 = still failing. Never prints secrets (no keys are read here).
 */
import { execFile } from "node:child_process";
import { appendFileSync } from "node:fs";
import { lookup } from "node:dns/promises";

const argv = process.argv.slice(2);
const wait = argv.includes("--wait");
const logFile = argv.includes("--log") ? argv[argv.indexOf("--log") + 1] : null;
const EVERY_MS = 2 * 60_000;
const MAX_MS = 2 * 60 * 60_000;
const MAX_SKEW_S = 5;
const HOSTS = ["api.modal.com", "generativelanguage.googleapis.com"];
const APP = [["web", process.env.WEB_URL ?? "http://localhost:3000/"], ["api", `${process.env.API_URL ?? "http://localhost:4000"}/health`]];

const log = (s) => {
  const line = `${new Date().toISOString()} preflight: ${s}`;
  console.log(line);
  if (logFile) appendFileSync(logFile, line + "\n");
};

const sntp = () => new Promise((resolve) => {
  execFile("sntp", ["-t", "5", "time.apple.com"], { timeout: 15_000 }, (err, stdout) => {
    const m = /^([+-]?\d+\.\d+)/m.exec(String(stdout ?? ""));
    resolve(m ? Number(m[1]) : err ? `sntp failed: ${err.message.split("\n")[0]}` : "sntp: no offset in output");
  });
});

async function checks() {
  const problems = [];
  for (const h of HOSTS) {
    try { await lookup(h); } catch (e) { problems.push(`DNS ${h}: ${e.code ?? e.message}`); }
  }
  const off = await sntp();
  if (typeof off !== "number") problems.push(`clock: ${off}`);
  else if (Math.abs(off) > MAX_SKEW_S) problems.push(`clock off by ${off.toFixed(1)} s (max ${MAX_SKEW_S})`);
  for (const [name, url] of APP) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) problems.push(`${name} HTTP ${r.status}`);
    } catch (e) { problems.push(`${name} down (${e.cause?.code ?? e.message})`); }
  }
  return { problems, off };
}

const t0 = Date.now();
for (;;) {
  const { problems, off } = await checks();
  if (!problems.length) {
    log(`ok (DNS ok, clock ${typeof off === "number" ? `${off >= 0 ? "+" : ""}${off.toFixed(2)} s` : "?"}, web + api up)`);
    process.exit(0);
  }
  log(`not ready: ${problems.join("; ")}`);
  if (!wait || Date.now() - t0 + EVERY_MS > MAX_MS) {
    log(wait ? "gave up after 2 h: not starting the run offline" : "not ready");
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, EVERY_MS));
}
