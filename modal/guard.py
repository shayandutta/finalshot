"""
GPU budget guard for every frameloop Modal app (2026-11-21, after a missing library made Modal restart
an A100 container for ~19 min while the hard stop only counted calls that came back).

Rules it enforces:
  1. Spend is GPU time from CONTAINER START (wall clock x rate), not returned calls. Every GPU container
     registers itself in the "frameloop-gpu-meter" Dict the moment it starts (before loading anything)
     and heartbeats every 5 s, so a container that crashes while loading is still counted. Drivers also
     keep a wall-clock upper bound (first call -> now + scaledown, x rate) and use the higher of the two.
  2. No automatic retries (retries=0).
  3. max_containers=1 for tests.
  4. Startup and execution timeouts on every GPU class/function.
  5. Two failed starts in a row -> the app is disabled in the container (every later start skips loading
     and every call fails at once); on the caller side, two failed calls in a row -> the runner itself
     runs `modal app stop -y <app id>` and exits. Clear the flag with: modal run modal/guard.py::reset --app <name>

Use (inside an app file):
  from guard import gpu_kwargs, Metered, Watchdog
  @app.cls(image=image.add_local_python_source("guard"), **gpu_kwargs(gpu="L4", usd_per_sec=..., test=True, timeout=600))
  class X(Metered):
      app_name, usd_per_sec = "frameloop-x", 0.0003
      @modal.enter()
      def load(self):
          self.guarded_load(self._load)        # registers + heartbeats, counts failed starts
      @modal.exit()
      def stop(self):
          self.mark_stopped()                  # /usage stops counting it as running
      @modal.method()
      def run(self, ...):
          self.ready()                         # raises at once if the load failed / app disabled
Report: modal run modal/guard.py::report          (worst-case GPU spend today, per app)
"""
import os
import threading
import time
import uuid

import modal

METER = "frameloop-gpu-meter"
HEARTBEAT_S = 5
RUNNING_FRESH_S = 15  # a container counts as running only if it beat within this window (3 beats)
FAILED_STARTS_TO_STOP = 2
STARTUP_TIMEOUT_S = 600  # image pull + weights load; a start slower than this is a failure

guard_app = modal.App("frameloop-guard")


def gpu_kwargs(*, gpu, timeout: int, test: bool, scaledown: int = 30, startup_timeout: int = STARTUP_TIMEOUT_S, max_containers: int = 1, **kw) -> dict:
    """The guarded settings for any GPU class/function: no retries, timeouts, one container when testing."""
    return dict(gpu=gpu, timeout=timeout, startup_timeout=startup_timeout, scaledown_window=scaledown, retries=0,
                max_containers=1 if test else max_containers, **kw)


def _meter():
    return modal.Dict.from_name(METER, create_if_missing=True)


class Metered:
    """Mixin for GPU classes: container-start metering, heartbeats, failed-start counting, disable switch."""

    app_name = "frameloop"
    usd_per_sec = 0.0

    def guarded_load(self, load_fn):
        d = _meter()
        self._key = f"{self.app_name}:{os.environ.get('MODAL_TASK_ID') or uuid.uuid4().hex[:12]}"
        self._started = time.time()
        self.load_error = None
        entry = {"app": self.app_name, "cls": type(self).__name__, "rate": self.usd_per_sec, "start": self._started,
                 "last": self._started, "state": "starting", "day": time.strftime("%Y-%m-%d", time.gmtime())}
        d[self._key] = entry

        self._stopped = False

        def beat():
            while not self._stopped:
                time.sleep(HEARTBEAT_S)
                if self._stopped:
                    return
                try:
                    cur = d.get(self._key) or entry
                    cur["last"] = time.time()
                    if not self._stopped:  # mark_stopped() may have run while we read
                        d[self._key] = cur
                except Exception:  # noqa: BLE001
                    pass

        threading.Thread(target=beat, daemon=True).start()
        disabled = d.get(f"disabled:{self.app_name}")
        if disabled:
            self.load_error = f"app disabled by the budget guard: {disabled.get('reason')}"
            self._mark("disabled")
            return
        try:
            load_fn()
        except Exception as e:  # noqa: BLE001  (never crash: Modal would restart the container on the GPU)
            self.load_error = f"{type(e).__name__}: {str(e)[:300]}"
            fails = int(d.get(f"fails:{self.app_name}", 0)) + 1
            d[f"fails:{self.app_name}"] = fails
            self._mark("failed")
            print(f"guard: failed start {fails}/{FAILED_STARTS_TO_STOP}: {self.load_error}", flush=True)
            if fails >= FAILED_STARTS_TO_STOP:
                d[f"disabled:{self.app_name}"] = {"at": time.time(), "reason": f"{fails} failed starts in a row: {self.load_error}"}
            return
        d[f"fails:{self.app_name}"] = 0
        self._mark("ready")

    def _mark(self, state: str):
        try:
            d = _meter()
            cur = d.get(self._key) or {}
            cur.update(state=state, last=time.time())
            d[self._key] = cur
        except Exception:  # noqa: BLE001
            pass

    def mark_stopped(self):
        """Call from @modal.exit: the container is shutting down, so /usage stops counting it as running.
        Stops the heartbeat first so a late beat cannot revive the entry."""
        self._stopped = True
        if getattr(self, "_key", None):
            self._mark("stopped")

    def ready(self):
        if self.load_error:
            raise RuntimeError(f"model not loaded: {self.load_error}")

    def age(self) -> float:
        return time.time() - self._started


def container_spend(app_names=None, since: float = 0.0, scaledown: int = 30, now: float | None = None) -> tuple[float, list]:
    """Worst-case $ from the meter: (last heartbeat + one beat + scaledown - start) x rate, per container.
    A container still beating is counted up to now."""
    now = now or time.time()
    rows, total = [], 0.0
    for k, v in _meter().items():
        if not isinstance(v, dict) or "start" not in v or k.startswith(("fails:", "disabled:")):
            continue
        if app_names and v.get("app") not in app_names:
            continue
        if v["start"] < since:
            continue
        end = min(now, v.get("last", v["start"]) + HEARTBEAT_S) + scaledown
        usd = max(0.0, end - v["start"]) * float(v.get("rate", 0))
        total += usd
        rows.append({**v, "key": k, "usd": round(usd, 4), "seconds": round(end - v["start"], 1)})
    return total, rows


def count_running(rows: list, now: float | None = None, fresh_s: float = RUNNING_FRESH_S) -> int:
    """Containers that are really up: state starting/ready AND a heartbeat within `fresh_s` seconds.
    A container killed without its exit hook keeps state "ready" but stops beating, so it drops out."""
    now = now or time.time()
    return sum(1 for r in rows if r.get("state") in ("starting", "ready") and now - float(r.get("last", r.get("start", 0))) <= fresh_s)


class GuardStop(RuntimeError):
    """The guard stopped the app (raised instead of exiting when on_halt="raise")."""


class Watchdog:
    """Driver side: a hard stop that also covers containers which never answer. Before each call and every
    10 s while calls run, spend = max(meter since start, wall clock since the first call x rate) + prior;
    over the cap -> stop the app and exit."""

    def __init__(self, app_names: list, cap_usd: float, prior_usd: float, usd_per_sec: float, scaledown: int = 30, app_id: str | None = None,
                 on_halt: str = "exit"):
        self.app_names, self.cap, self.prior, self.rate, self.scaledown = app_names, cap_usd, prior_usd, usd_per_sec, scaledown
        self.since = time.time()
        self.first_call: float | None = None
        self.app_id = app_id
        self.on_halt = on_halt  # "exit" (runners) or "raise" (self-tests)
        self.halted: str | None = None
        self.failed_calls = 0
        self._stop = threading.Event()
        threading.Thread(target=self._loop, daemon=True).start()

    def spent(self) -> float:
        metered, _ = container_spend(self.app_names, since=self.since - 60, scaledown=self.scaledown)
        wall = 0.0 if self.first_call is None else (time.time() - self.first_call + self.scaledown) * self.rate
        return self.prior + max(metered, wall)

    def before_call(self, next_usd: float, label: str):
        self.first_call = self.first_call or time.time()
        s = self.spent()
        if s + next_usd > self.cap:
            self.halt(f"~${s:.3f} spent, {label} would need ~${next_usd:.3f} more (cap ${self.cap})")

    def call(self, fn, args: tuple, next_usd: float, label: str):
        """Run one remote call under the guard: cap check first; two failed calls in a row stop the app."""
        self.before_call(next_usd, label)
        try:
            out = fn(*args)
        except Exception as e:  # noqa: BLE001
            self.failed_calls += 1
            print(f"guard: {label} failed ({self.failed_calls}/{FAILED_STARTS_TO_STOP}): {type(e).__name__}: {str(e)[:200]}", flush=True)
            if self.failed_calls >= FAILED_STARTS_TO_STOP:
                self.halt(f"{self.failed_calls} failed calls in a row")
            raise
        self.failed_calls = 0
        return out

    def halt(self, why: str):
        print(f"\nBUDGET GUARD hard stop: {why}", flush=True)
        if self.app_id:
            # the caller stops the app itself (the CLI is the one stop path that's always there)
            import subprocess

            r = subprocess.run([os.environ.get("MODAL_CLI", "modal"), "app", "stop", "-y", self.app_id], capture_output=True, text=True)
            print(f"guard: modal app stop {self.app_id}: {'ok' if r.returncode == 0 else r.stderr.strip()[:200]}", flush=True)
        self.halted = why
        if self.on_halt == "raise":
            raise GuardStop(why)
        os._exit(3)

    def _loop(self):
        while not self._stop.wait(10):
            try:
                s = self.spent()
                if s > self.cap:
                    self.halt(f"~${s:.3f} spent while a call was running (cap ${self.cap})")
            except Exception:  # noqa: BLE001
                pass

    def close(self):
        self._stop.set()


@guard_app.local_entrypoint()
def report(day: str = ""):
    """Worst-case GPU spend per app for a UTC day (default today), from container starts."""
    day = day or time.strftime("%Y-%m-%d", time.gmtime())
    _, rows = container_spend()
    rows = [r for r in rows if r.get("day") == day]
    by = {}
    for r in rows:
        by.setdefault(r["app"], [0.0, 0, 0.0])
        by[r["app"]][0] += r["usd"]
        by[r["app"]][1] += 1
        by[r["app"]][2] += r["seconds"]
    for a, (usd, n, sec) in sorted(by.items()):
        print(f"{a:20s} {n:3d} containers  {sec:8.0f} s  worst case ${usd:.3f}")
    print(f"total (metered apps only) ${sum(v[0] for v in by.values()):.3f}")


@guard_app.local_entrypoint()
def reset(app: str):
    """Re-enable an app the guard disabled (after fixing what made it fail)."""
    d = _meter()
    for k in (f"disabled:{app}", f"fails:{app}"):
        d.pop(k, None)
    print(f"{app}: re-enabled")
