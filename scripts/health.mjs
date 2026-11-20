#!/usr/bin/env node
/** pnpm health: is the dev app up? web :3000, api :4000/health. Exit 1 if anything is down. */
const checks = [
  ["web", process.env.WEB_URL ?? "http://localhost:3000/"],
  ["api", `${process.env.API_URL ?? "http://localhost:4000"}/health`],
];
let down = 0;
for (const [name, url] of checks) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    console.log(`${name.padEnd(4)} ${res.ok ? "up" : `HTTP ${res.status}`}  ${url}`);
    if (!res.ok) down++;
  } catch (err) {
    console.log(`${name.padEnd(4)} DOWN  ${url}  (${err.cause?.code ?? err.message})`);
    down++;
  }
}
process.exit(down ? 1 : 0);
