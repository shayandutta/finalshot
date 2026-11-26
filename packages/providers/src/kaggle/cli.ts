import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface KaggleAuth {
  cliPath: string; // the kaggle binary (project venv by default)
  username: string;
  key: string; // new-style API token ("KGAT_...") or a legacy key
}

/**
 * Credentials go to the CLI only through its environment, never as arguments
 * (arguments show up in `ps`) and never in logs. New-style tokens use
 * KAGGLE_API_TOKEN; legacy keys use KAGGLE_USERNAME + KAGGLE_KEY.
 */
function authEnv(auth: KaggleAuth): NodeJS.ProcessEnv {
  const { KAGGLE_KEY: _a, KAGGLE_API_TOKEN: _b, ...rest } = process.env;
  return auth.key.startsWith("KGAT_")
    ? { ...rest, KAGGLE_API_TOKEN: auth.key }
    : { ...rest, KAGGLE_USERNAME: auth.username, KAGGLE_KEY: auth.key };
}

/**
 * The program and arguments that run the CLI (argument list, never a shell). A JavaScript CLI (`.mjs` / `.cjs` / `.js`,
 * e.g. the test's fake kaggle, or KAGGLE_CLI pointing at a script) runs through this Node (`process.execPath`): Windows
 * cannot execute a script file directly (only .exe / .com), and macOS / Linux then need no executable bit. Pure.
 */
export function cliCommand(cliPath: string, args: string[], execPath = process.execPath): { file: string; args: string[] } {
  return /\.(?:mjs|cjs|js)$/i.test(cliPath) ? { file: execPath, args: [cliPath, ...args] } : { file: cliPath, args };
}

/** Run one kaggle CLI command (argument list, no shell). Returns stdout; throws with stderr on failure. */
export async function kaggle(auth: KaggleAuth, args: string[], timeoutMs = 10 * 60_000): Promise<string> {
  if (!auth.key) throw new Error("KAGGLE_KEY / KAGGLE_API_TOKEN is not set");
  try {
    const cmd = cliCommand(auth.cliPath, args);
    const { stdout } = await run(cmd.file, cmd.args, { env: authEnv(auth), timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024 });
    return stdout;
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message: string };
    throw new Error(`kaggle ${args.slice(0, 2).join(" ")} failed: ${(e.stderr || e.stdout || e.message).trim().slice(-500)}`);
  }
}

/**
 * Follow a running notebook's log live (`kaggle kernels logs -f`) and call
 * onLine for every line. Returns a stop function. Ends by itself when the run ends.
 */
export function followLogs(auth: KaggleAuth, slug: string, onLine: (line: string) => void): () => void {
  const cmd = cliCommand(auth.cliPath, ["kernels", "logs", "-f", slug]);
  const child = spawn(cmd.file, cmd.args, { env: authEnv(auth), stdio: ["ignore", "pipe", "ignore"] });
  let buf = "";
  child.stdout.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const l of lines) onLine(l);
  });
  child.on("error", () => undefined); // CLI missing etc.: we still get the final result at the end
  return () => { if (child.exitCode === null) child.kill(); };
}

export type RunState = "queued" | "running" | "complete" | "error";

/** `kaggle kernels status` prints e.g. `user/kernel has status "KernelWorkerStatus.RUNNING"`. */
export function parseKernelStatus(stdout: string): RunState {
  const s = (/status "([^"]+)"/.exec(stdout)?.[1] ?? stdout).toLowerCase();
  if (s.includes("complete")) return "complete";
  if (s.includes("error") || s.includes("cancel")) return "error";
  if (s.includes("running")) return "running";
  return "queued";
}
