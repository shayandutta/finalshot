#!/usr/bin/env node
// A stand-in for the kaggle CLI, for tests. State lives in FAKE_KAGGLE_STATE.
// FAKE_KAGGLE_SCENARIO: ok (all shots ok) | partial (first shot fails) | error (kernel errors)
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const state = process.env.FAKE_KAGGLE_STATE;
const scenario = process.env.FAKE_KAGGLE_SCENARIO ?? "ok";
const args = process.argv.slice(2);
const flag = (f) => args[args.indexOf(f) + 1];
const file = (n) => join(state, n);

// record how we were authenticated (never the secret itself), and fail if it leaked into argv
writeFileSync(file("auth.txt"), process.env.KAGGLE_API_TOKEN ? "api-token" : process.env.KAGGLE_KEY ? "legacy" : "none");
if (args.some((a) => a.startsWith("KGAT_"))) { console.error("secret in argv"); process.exit(2); }

const [group, cmd] = args;
if (group === "datasets" && cmd === "version") {
  copyFileSync(join(flag("-p"), "manifest.json"), file("manifest.json"));
  console.log("Dataset version is being created.");
} else if (group === "datasets" && cmd === "status") {
  console.log("ready");
} else if (group === "kernels" && cmd === "push") {
  copyFileSync(join(flag("-p"), "kernel-metadata.json"), file("kernel-metadata.json"));
  writeFileSync(file("polls"), "0");
  console.log("Kernel version 1 successfully pushed.");
} else if (group === "kernels" && cmd === "status") {
  const polls = Number(readFileSync(file("polls"), "utf8")) + 1;
  writeFileSync(file("polls"), String(polls));
  const s = polls < 2 ? "RUNNING" : scenario === "error" ? "ERROR" : "COMPLETE";
  console.log(`${args[2]} has status "KernelWorkerStatus.${s}"`);
} else if (group === "kernels" && cmd === "output") {
  const out = flag("-p");
  mkdirSync(join(out, "outputs"), { recursive: true });
  writeFileSync(join(out, `${args[2].split("/")[1]}.log`), "Traceback: CUDA out of memory (fake log)\n");
  if (scenario !== "error" && existsSync(file("manifest.json"))) {
    const m = JSON.parse(readFileSync(file("manifest.json"), "utf8"));
    const shots = m.shots.map((s, i) => (scenario === "partial" && i === 0 ? { shotId: s.shotId, ok: false, error: "out of GPU memory at 17 frames", seconds: 3 } : { shotId: s.shotId, ok: true, seconds: 5 }));
    for (const s of shots.filter((x) => x.ok)) copyFileSync(process.env.FAKE_KAGGLE_CLIP, join(out, "outputs", `${s.shotId}.mp4`));
    writeFileSync(join(out, "outputs", "results.json"), JSON.stringify({ runId: m.runId, model: "fake", shots }));
  }
} else {
  console.error(`fake kaggle: unsupported ${args.join(" ")}`);
  process.exit(1);
}
