"""CPU-only self-test of modal/guard.py (costs < $0.01): modal run modal/guard_selftest.py
A class whose load always fails: start 1 fails, start 2 fails -> the app is disabled (and stopped); the
meter has both containers. Cleans up its meter entries and flags at the end."""
import time

import modal

from guard import Metered, Watchdog, _meter, container_spend, gpu_kwargs

app = modal.App("frameloop-guard-selftest")
image = modal.Image.debian_slim(python_version="3.11").add_local_python_source("guard")
NAME = "frameloop-guard-selftest"


@app.cls(image=image, **gpu_kwargs(gpu=None, timeout=60, test=True, scaledown=2, cpu=0.25, memory=256))
class Broken(Metered):
    app_name, usd_per_sec = NAME, 0.0001

    @modal.enter()
    def load(self):
        self.guarded_load(self._load)

    def _load(self):
        raise ImportError("pretend a library is missing")

    @modal.method()
    def run(self) -> str:
        self.ready()
        return "loaded"


@app.local_entrypoint()
def main():
    d = _meter()
    for k in (f"disabled:{NAME}", f"fails:{NAME}"):
        d.pop(k, None)
    t0 = time.time()
    results = []
    # caller side: two failed calls in a row -> the runner stops the app itself (modal app stop) and exits
    wd = Watchdog([NAME], cap_usd=0.05, prior_usd=0.0, usd_per_sec=0.0001, scaledown=2, app_id=app.app_id)
    print("app id:", app.app_id, flush=True)
    for i in range(3):
        try:
            results.append(wd.call(Broken().run.remote, (), 0.001, f"call {i + 1}"))
        except Exception as e:  # noqa: BLE001
            results.append(f"{type(e).__name__}: {str(e)[:90]}")
    for r in results:
        print("call:", r)
    print("fails:", d.get(f"fails:{NAME}"), "| disabled:", bool(d.get(f"disabled:{NAME}")))
    total, rows = container_spend([NAME], since=t0 - 5, scaledown=2)
    print(f"metered containers: {len(rows)}, worst case ${total:.5f}")
    for r in rows:
        d.pop(r["key"], None)
    for k in (f"disabled:{NAME}", f"fails:{NAME}"):
        d.pop(k, None)
