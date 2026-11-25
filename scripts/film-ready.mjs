#!/usr/bin/env node
// Readiness check before a paid fal film (Shayan 2026-11-26: "take all precautions"). Reads .env for the PRESENCE of
// keys (never prints a key) and the numeric caps; sums the spend ledger. Exit 1 when something blocks the film.
import { existsSync, readFileSync } from "node:fs";

const env = {};
for (const line of (existsSync(".env") ? readFileSync(".env", "utf8") : "").split("\n")) {
  const m = line.replace(/\s+#.*$/, "").match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim();
}
const ledger = (existsSync("out/spend/ledger.jsonl") ? readFileSync("out/spend/ledger.jsonl", "utf8") : "")
  .split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
const spent = (app) => ledger.filter((e) => e.app === app && typeof e.jobUsd === "number").reduce((s, e) => s + e.jobUsd, 0);
const num = (k, d) => (env[k] !== undefined && env[k] !== "" ? Number(env[k]) : d);

const rows = [];
const check = (ok, what, fix) => rows.push({ ok, what, fix });
check(!!env.FAL_KEY, "FAL_KEY set", "add FAL_KEY=<your fal key> to .env, then restart pnpm dev:supervised");
const film = num("FILM_BUDGET_USD", 12);
check(film <= 6, `FILM_BUDGET_USD = $${film} (per-film cap, retakes included)`, "add FILM_BUDGET_USD=6 to .env");
const falCap = num("FAL_MAX_USD", 10);
const falSpent = spent("fal");
check(falCap - falSpent >= 6, `fal: $${falSpent.toFixed(2)} spent of FAL_MAX_USD $${falCap}`, "raise FAL_MAX_USD (and top up fal)");
const vCap = num("VERTEX_MAX_USD", 30);
const vSpent = spent("vertex");
check(vCap - vSpent >= 2, `Vertex: $${vSpent.toFixed(2)} spent of VERTEX_MAX_USD $${vCap} (keyframes, planner, judges)`, "top up Google, raise VERTEX_MAX_USD (e.g. 40)");

for (const r of rows) console.log(`${r.ok ? "OK  " : "FIX "} ${r.what}${r.ok ? "" : `\n      -> ${r.fix}`}`);
console.log('\nthen: pick "Best value (Kling + Seedance)" in the composer; pnpm preflight runs before each paid step');
process.exit(rows.every((r) => r.ok) ? 0 : 1);
