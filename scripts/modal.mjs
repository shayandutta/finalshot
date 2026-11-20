#!/usr/bin/env node
// pnpm modal:deploy | modal:prefetch [ltx2|wan22|klein4b|all] | modal:smoke-klein [n] | modal:spent
// Runs the Modal CLI from .venv-modal with MODAL_TOKEN_ID / MODAL_TOKEN_SECRET read from .env
// (never printed). Deploy prints the endpoint URL to put in MODAL_VIDEO_URL.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const env = { ...process.env };
for (const line of readFileSync(".env", "utf8").split("\n")) {
  const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*(#.*)?$/.exec(line);
  if (m && !(m[1] in process.env)) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
if (!env.MODAL_TOKEN_ID || !env.MODAL_TOKEN_SECRET) {
  console.error("Set MODAL_TOKEN_ID and MODAL_TOKEN_SECRET in .env (modal.com -> Settings -> API tokens).");
  process.exit(1);
}
const cli = ".venv-modal/bin/modal";
if (!existsSync(cli)) {
  console.error("Missing .venv-modal: python3 -m venv .venv-modal && .venv-modal/bin/pip install modal");
  process.exit(1);
}
const [cmd, arg] = process.argv.slice(2);
const args = cmd === "deploy" ? ["deploy", "modal/frameloop_video.py"]
  : cmd === "prefetch" ? ["run", "modal/frameloop_video.py::prefetch", "--which", arg ?? "all"]
  : cmd === "smoke-klein" ? ["run", "modal/frameloop_video.py::smoke_klein", "--n", arg ?? "3"] // paid: ~$0.02
  : cmd === "spent" ? ["billing", "report", "--for", "this month", "--json"]
  : null;
if (!args) {
  console.error("usage: modal.mjs deploy | prefetch [ltx2|wan22|klein4b|all] | smoke-klein [n] | spent");
  process.exit(1);
}
if (cmd === "spent") {
  const out = spawnSync(cli, args, { env, encoding: "utf8", maxBuffer: 10 << 20 });
  if (out.status !== 0) { console.error(out.stderr); process.exit(1); }
  const rows = JSON.parse(out.stdout);
  const spent = rows.reduce((s, r) => s + Number(r.cost ?? 0), 0);
  console.log(`Modal this month: $${spent.toFixed(2)} spent of the $30 free credit -> ~$${Math.max(0, 30 - spent).toFixed(2)} left`);
  process.exit(0);
}
const r = spawnSync(cli, args, { stdio: "inherit", env });
if (cmd === "deploy" && r.status === 0) console.log("\nPut the 'api' web endpoint URL above into MODAL_VIDEO_URL in .env.");
process.exit(r.status ?? 1);
