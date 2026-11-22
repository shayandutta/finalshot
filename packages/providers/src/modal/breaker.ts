import { execFile } from "node:child_process";
import { PermanentError } from "../types";

/** CLAUDE.md money rule: the caller stops a Modal app after this many failed calls in a row. */
export const MODAL_FAILED_CALLS_TO_STOP = 2;

/** Every call to a Modal app the worker's guard stopped fails with this until the breaker is reset. */
export class ModalAppStoppedError extends PermanentError {
  constructor(readonly appName: string, reason: string) {
    super(`Modal app ${appName} was stopped by the worker's budget guard (${reason}); calls are refused until the cause is fixed and the guard is reset (restart the worker, or resetModalBreaker("${appName}"))`);
    this.name = "ModalAppStoppedError";
  }
}

export type StopApp = (appName: string) => Promise<void>;

/** `<cli> app stop -y <app>`; the CLI is MODAL_CLI (default `modal` on PATH). Credentials come from the env. */
export function cliStopApp(cli: string = process.env.MODAL_CLI || "modal"): StopApp {
  return (appName) =>
    new Promise((resolve, reject) => {
      // unit tests use fakes; never stop a real app from a test run
      if (process.env.VITEST && process.env.LIVE_TESTS !== "1") return reject(new Error("not stopping a real Modal app from unit tests"));
      execFile(cli, ["app", "stop", "-y", appName], { timeout: 60_000 }, (err, _stdout, stderr) =>
        err ? reject(new Error(`${cli} app stop ${appName} failed: ${String(stderr || err.message).slice(0, 200)}`)) : resolve(),
      );
    });
}

/**
 * Worker-side guard for one Modal app: counts provider-side failures in a row (a 5xx from the endpoint,
 * a job Modal reports failed). On the 2nd it stops the app with the Modal CLI and refuses every later
 * call (ModalAppStoppedError) until reset. Our own network errors ("Modal request failed": DNS, connect
 * timeout, fetch failed) never reach it, so a flaky Wi-Fi can't stop the app.
 */
export class ModalBreaker {
  private failures = 0;
  private tripped: string | null = null;
  private lastError = "";
  stopping: Promise<void> | null = null;

  constructor(
    readonly appName: string,
    private readonly stopApp: StopApp = cliStopApp(),
    private readonly threshold = MODAL_FAILED_CALLS_TO_STOP,
    private readonly log: (msg: string) => void = (m) => console.warn(m),
  ) {}

  /** Throws at once when the app was stopped. */
  check(): void {
    if (this.tripped) throw new ModalAppStoppedError(this.appName, this.tripped);
  }

  get consecutiveFailures(): number {
    return this.failures;
  }
  get isTripped(): boolean {
    return this.tripped !== null;
  }

  /** A call that completed (a job that succeeded): the run of failures is broken. */
  success(): void {
    if (!this.tripped) this.failures = 0;
  }

  /** A provider-side failure. On the threshold the app is stopped (awaited) and the breaker trips. */
  async failure(error: string): Promise<void> {
    if (this.tripped) return;
    this.failures += 1;
    this.lastError = error.slice(0, 200);
    this.log(`modal guard: ${this.appName} failed call ${this.failures}/${this.threshold}: ${this.lastError}`);
    if (this.failures < this.threshold) return;
    this.tripped = `${this.failures} failed calls in a row, last: ${this.lastError}`;
    this.stopping = this.stopApp(this.appName).then(
      () => this.log(`modal guard: stopped ${this.appName} (modal app stop)`),
      (e: Error) => this.log(`modal guard: could not stop ${this.appName}: ${e.message}`),
    );
    await this.stopping;
  }

  reset(): void {
    this.failures = 0;
    this.tripped = null;
    this.lastError = "";
    this.stopping = null;
  }
}

const breakers = new Map<string, ModalBreaker>();

/** One breaker per Modal app, shared by every adapter that calls it (video + image share frameloop-video). */
export function modalBreaker(appName: string, stopApp?: StopApp): ModalBreaker {
  let b = breakers.get(appName);
  if (!b) breakers.set(appName, (b = new ModalBreaker(appName, stopApp)));
  return b;
}

export function resetModalBreaker(appName?: string): void {
  for (const [name, b] of breakers) if (!appName || name === appName) b.reset();
}

/** `https://<workspace>--frameloop-video-api.modal.run` -> `frameloop-video` (the app's web function is `api`). */
export function modalAppNameFromUrl(url: string): string | null {
  const m = /--([a-z0-9-]+?)-api(?:-[a-z0-9]+)?\.modal\.run/i.exec(url);
  return m ? m[1]! : null;
}
