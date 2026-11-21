#!/usr/bin/env node
/**
 * Spend ledger (CLAUDE.md): every paid call appends one line to out/spend/ledger.jsonl.
 *   node scripts/spend.mjs add --app frameloop-video --item "Ridge regression" --guard 0.41 --job 0.33 --source "guard /usage since 1763... + job records"
 *   node scripts/spend.mjs usage [--since <unix seconds>]   GPU $ from container start (guard meter, frameloop-video)
 *   node scripts/spend.mjs total [--day 2026-11-22]           totals from the ledger
 * A value that was not measured is written as null and printed as NOT MEASURED. Secrets are never printed.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LEDGER = join(ROOT, "out", "spend", "ledger.jsonl");
const [cmd, ...rest] = process.argv.slice(2);
const arg = (name) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
const num = (v) => (v === undefined || v === "" || v === "null" ? null : Number(v));
const usd = (v) => (v == null ? "NOT MEASURED" : `$${v.toFixed(4)}`);

function loadEnv() {
  const f = join(ROOT, ".env");
  if (!existsSync(f)) return;
  for (const line of readFileSync(f, "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/\s+#.*$/, "").replace(/^"|"$/g, "");
  }
}

export function append(entry) {
  mkdirSync(dirname(LEDGER), { recursive: true });
  const line = { time: entry.time ?? new Date().toISOString(), app: entry.app, item: entry.item, guardUsd: entry.guardUsd ?? null, jobUsd: entry.jobUsd ?? null, source: entry.source };
  if (!line.app || !line.item || !line.source) throw new Error("app, item and source are required");
  appendFileSync(LEDGER, JSON.stringify(line) + "\n");
  return line;
}

async function usage(since) {
  loadEnv();
  const url = (process.env.MODAL_VIDEO_URL ?? "").replace(/\/$/, "");
  if (!url) throw new Error("MODAL_VIDEO_URL is not set");
  const res = await fetch(`${url}/usage?since=${since}`, { headers: { "Modal-Key": process.env.MODAL_PROXY_KEY ?? "", "Modal-Secret": process.env.MODAL_PROXY_SECRET ?? "" }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`/usage -> ${res.status}`);
  return res.json();
}

function rows() {
  return existsSync(LEDGER) ? readFileSync(LEDGER, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
}

if (cmd === "add") {
  const line = append({ app: arg("app"), item: arg("item"), guardUsd: num(arg("guard")), jobUsd: num(arg("job")), source: arg("source"), time: arg("time") });
  console.log(`ledger + ${line.item}: guard ${usd(line.guardUsd)}, job ${usd(line.jobUsd)}`);
} else if (cmd === "usage") {
  const since = Number(arg("since") ?? Math.floor(Date.now() / 1000) - 86400);
  const u = await usage(since);
  console.log(JSON.stringify(u));
} else if (cmd === "total") {
  const day = arg("day");
  const list = rows().filter((r) => !day || r.time.startsWith(day));
  const sum = (k) => list.reduce((s, r) => s + (r[k] ?? 0), 0);
  const unmeasured = (k) => list.filter((r) => r[k] == null).length;
  for (const r of list) console.log(`${r.time.slice(0, 16)}  ${r.app.padEnd(18)} ${usd(r.guardUsd).padStart(13)} guard  ${usd(r.jobUsd).padStart(13)} job  ${r.item}`);
  console.log(`total${day ? ` ${day}` : ""}: guard $${sum("guardUsd").toFixed(4)} (${unmeasured("guardUsd")} NOT MEASURED), job $${sum("jobUsd").toFixed(4)} (${unmeasured("jobUsd")} NOT MEASURED), ${list.length} entries`);
} else {
  console.log("usage: spend.mjs add|usage|total (see the header)");
}
