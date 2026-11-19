#!/usr/bin/env node
// pnpm modal:deploy | modal:prefetch [ltx2|wan22|all]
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
  : null;
if (!args) {
  console.error("usage: modal.mjs deploy | prefetch [ltx2|wan22|all]");
  process.exit(1);
}
const r = spawnSync(cli, args, { stdio: "inherit", env });
if (cmd === "deploy" && r.status === 0) console.log("\nPut the 'api' web endpoint URL above into MODAL_VIDEO_URL in .env.");
process.exit(r.status ?? 1);
