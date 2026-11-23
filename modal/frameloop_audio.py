"""
frameloop sound on Modal (Part 5): the film's music bed from ACE-Step 1.5, plus its beats and downbeats.

One L4 container (scale to zero, 30 s warm window), weights in their own Volume (downloaded by a CPU function, never
on the GPU), one proxy-authenticated web endpoint for the worker (POST /submit -> call id; GET /result/{id};
GET /usage = the budget guard's meter). Off by default in the pipeline (AUDIO_ENABLED=1 turns it on).

  music  ACE-Step 1.5, DiT "acestep-v15-turbo" (8 steps), no 5 Hz LM (thinking off)    MIT (code + weights)
         LICENSE: "Permission is hereby granted, free of charge, to any person obtaining a copy of this software
         and associated documentation ..."; model card (huggingface.co/ACE-Step/Ace-Step1.5): "License: mit",
         "You can strictly use the generated music for commercial purposes."
  beats  audio_core.track_beats (numpy: spectral flux + a comb at the asked tempo), our own code
  encode ffmpeg (Debian package): FLAC out

The ACE-Step Python API used here (AceStepHandler.initialize_service, GenerationParams, GenerationConfig,
generate_music) is from its docs/en/INFERENCE.md (read 2026-11-23); running it without the LM is NOT VERIFIED until
the first paid test (the docs never say an uninitialised LLMHandler is accepted; use_lm=True is the fallback).

Deploy:    modal deploy modal/frameloop_audio.py
Prefetch:  modal run modal/frameloop_audio.py::prefetch_weights      (CPU box; ~$0.01, NOT MEASURED)
Self-test: modal run modal/frameloop_audio.py::guard_selftest        (one L4 start + a 10 s bed; ~$0.05, NOT MEASURED)
"""
import base64
import os
import subprocess
import tempfile
import time
from pathlib import Path

import modal

from guard import GuardStop, Metered, Watchdog, _meter, container_spend, count_running, gpu_kwargs

APP_NAME = "frameloop-audio"
app = modal.App(APP_NAME)
weights = modal.Volume.from_name("frameloop-audio-weights", create_if_missing=True)

# modal.com/pricing, checked 2026-11-21 (same rates as frameloop_finish.py)
L4_USD_PER_SEC = 0.000222
CPU_CORE_USD_PER_SEC = 0.0000131
MEM_GIB_USD_PER_SEC = 0.00000222
GPU_CPU, GPU_MEM_GIB = 4, 16
AUDIO_USD_PER_SEC = L4_USD_PER_SEC + GPU_CPU * CPU_CORE_USD_PER_SEC + GPU_MEM_GIB * MEM_GIB_USD_PER_SEC  # ~$0.00031
CPU_BOX_USD_PER_SEC = 2 * CPU_CORE_USD_PER_SEC + 4 * MEM_GIB_USD_PER_SEC
SCALEDOWN = 30
AUDIO_TIMEOUT = 300  # one bed of <= 60 s; caps one call at ~$0.09
MAX_SECONDS = 60
ACESTEP_REPO = "https://github.com/ace-step/ACE-Step-1.5"
ACESTEP_COMMIT = "ca1e85fe9430179831e6bc6be790c332190a3866"  # main, 2026-11-23 (git ls-remote)
HF_REPO = "ACE-Step/Ace-Step1.5"
ROOT = "/weights/acestep"  # project_root for AceStepHandler; checkpoints under ROOT/checkpoints
DIT = "acestep-v15-turbo"
LM = "acestep-5Hz-lm-0.6B"

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "git", "libsndfile1")
    .run_commands(f"git clone {ACESTEP_REPO} /opt/acestep && cd /opt/acestep && git checkout {ACESTEP_COMMIT}")
    .pip_install("huggingface_hub[hf_transfer]", "fastapi[standard]", "numpy<2.3")
    # ace-step's pyproject requires nano-vllm (not on PyPI; only its built-in LM planner uses it, we don't): install the
    # package without deps, then every declared dependency except nano-vllm / vllm (2026-11-23: the plain install failed)
    .run_commands(
        "cd /opt/acestep && python -c \"import tomllib,re;d=tomllib.load(open('pyproject.toml','rb'))['project']['dependencies'];"
        "open('/tmp/req.txt','w').write('\\n'.join(x for x in d if not re.match(r'(nano-vllm|vllm)\\b',x)))\" && cat /tmp/req.txt",
        "pip install --extra-index-url https://download.pytorch.org/whl/cu128 -r /tmp/req.txt && cd /opt/acestep && pip install --no-deps -e .",
    )
    # ACE-Step's requirements reinstall huggingface_hub without the hf_transfer extra: plain downloads (2026-11-23)
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "0"})
    .add_local_file(Path(__file__).parent / "audio_core.py", "/root/audio_core.py")
    .add_local_python_source("guard")  # the budget guard (modal/guard.py), in every container
)


@app.function(image=image, volumes={"/weights": weights}, timeout=1800, cpu=2, memory=4096)
def prefetch():
    """ACE-Step weights into the volume on a cheap CPU box (the GPU never downloads)."""
    from huggingface_hub import snapshot_download

    t0 = time.time()
    os.makedirs(f"{ROOT}/checkpoints", exist_ok=True)
    snapshot_download(repo_id=HF_REPO, local_dir=f"{ROOT}/checkpoints")
    weights.commit()
    listing = subprocess.run(["find", ROOT, "-maxdepth", "3", "-type", "d"], capture_output=True, text=True).stdout
    size = subprocess.run(["du", "-sh", ROOT], capture_output=True, text=True).stdout
    return {"seconds": time.time() - t0, "dirs": listing, "size": size}


@app.cls(image=image, volumes={"/weights": weights}, cpu=GPU_CPU, memory=GPU_MEM_GIB * 1024,
         **gpu_kwargs(gpu="L4", timeout=AUDIO_TIMEOUT, test=False, max_containers=1, scaledown=SCALEDOWN, startup_timeout=300))
class Composer(Metered):
    """On the budget guard (modal/guard.py, CLAUDE.md): metered from container start, retries=0, startup and
    execution timeouts, 2 failed starts disable it. selftest=True: a separate pool whose load always fails."""

    usd_per_sec = AUDIO_USD_PER_SEC
    selftest: bool = modal.parameter(default=False)
    use_lm: bool = modal.parameter(default=False)

    @property
    def app_name(self):  # noqa: D401
        return f"{APP_NAME}-selftest" if self.selftest else APP_NAME

    @modal.enter()
    def load(self):
        self.guarded_load(self._load)

    @modal.exit()
    def stop(self):
        self.mark_stopped()

    def _load(self):
        if self.selftest:
            raise ImportError("guard self-test: forced load failure")
        import sys

        sys.path.insert(0, "/root")
        if not os.path.isdir(f"{ROOT}/checkpoints") or not os.listdir(f"{ROOT}/checkpoints"):
            # never download on the GPU: run prefetch_weights first
            raise FileNotFoundError(f"no ACE-Step weights in {ROOT}/checkpoints: run modal run modal/frameloop_audio.py::prefetch_weights")
        os.environ.setdefault("HF_HUB_OFFLINE", "1")
        from acestep.handler import AceStepHandler
        from acestep.llm_inference import LLMHandler

        t0 = time.time()
        self.dit = AceStepHandler()
        self.dit.initialize_service(project_root=ROOT, config_path=DIT, device="cuda")
        self.llm = LLMHandler()
        if self.use_lm:
            self.llm.initialize(checkpoint_dir=f"{ROOT}/checkpoints", lm_model_path=LM, backend="pt", device="cuda")
        self.load_seconds = time.time() - t0
        self.cold = True

    @modal.method()
    def compose(self, caption: str, duration: float, bpm: int = 88, seed: int = 7, steps: int = 8) -> dict:
        """Caption + length -> an instrumental FLAC bed (base64), its beats and downbeats (s), per-stage seconds."""
        self.ready()
        import audio_core as ac
        from acestep.inference import GenerationConfig, GenerationParams, generate_music

        duration = float(max(5.0, min(MAX_SECONDS, duration)))
        t0 = time.time()
        with tempfile.TemporaryDirectory() as tmp:
            params = GenerationParams(caption=caption, lyrics="[Instrumental]", instrumental=True, duration=duration, bpm=int(bpm),
                                      inference_steps=int(steps), seed=int(seed), thinking=self.use_lm, use_cot_metas=False,
                                      use_cot_caption=False, use_cot_language=False)
            config = GenerationConfig(batch_size=1, audio_format="flac", use_random_seed=False)
            result = generate_music(self.dit, self.llm, params, config, save_dir=tmp)
            if not result.success or not result.audios:
                raise RuntimeError(f"ACE-Step failed: {str(result.error)[:300]}")
            src = result.audios[0]["path"]
            t1 = time.time()
            out = os.path.join(tmp, "bed.flac")  # 48 kHz stereo, trimmed to the asked length
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", src, "-ar", "48000", "-ac", "2", "-t", f"{duration:.3f}", out], check=True)
            beats = ac.track_beats(ac.decode_mono(out), bpm)
            audio = base64.b64encode(open(out, "rb").read()).decode()
        t2 = time.time()
        cold, self.cold = self.cold, False
        return {"audio_b64": audio, "format": "flac", "duration": duration, "caption": caption, "seed": seed, **beats,
                "seconds": {"generate": round(t1 - t0, 2), "beats": round(t2 - t1, 2), "total": round(t2 - t0, 2)},
                "cold": cold, "load_seconds": round(self.load_seconds, 2), "usd_per_sec": AUDIO_USD_PER_SEC}


@app.function(image=image, timeout=600)
@modal.asgi_app(requires_proxy_auth=True)
def api():
    """POST /submit -> {call_id}; GET /result/{call_id} -> running | succeeded (+flac, beats) | failed; GET /usage."""
    from fastapi import FastAPI
    from pydantic import BaseModel

    web = FastAPI()

    class Job(BaseModel):
        caption: str
        duration: float
        bpm: int = 88
        seed: int = 7
        steps: int = 8
        use_lm: bool = False

    @web.post("/submit")
    def submit(job: Job):
        call = Composer(use_lm=job.use_lm).compose.spawn(job.caption[:500], job.duration, job.bpm, job.seed, job.steps)
        return {"call_id": call.object_id, "submitted_at": time.time()}

    @web.get("/usage")
    def usage(since: float = 0.0):
        """Budget guard: worst-case $ of this app's containers started since `since` (unix s), from container start."""
        total, rows = container_spend([APP_NAME], since=since)
        return {"usd": round(total, 4), "containers": len(rows), "running": count_running(rows)}

    @web.get("/result/{call_id}")
    def result(call_id: str):
        call = modal.FunctionCall.from_id(call_id)
        try:
            out = call.get(timeout=0)
        except TimeoutError:
            return {"state": "running"}
        except Exception as e:  # noqa: BLE001
            return {"state": "failed", "error": str(e)[:500]}
        rate = out["usd_per_sec"]
        out["usd_run"] = round(out["seconds"]["total"] * rate, 5)
        out["usd_cold"] = round((out["load_seconds"] + 15) * rate, 5) if out.get("cold") else 0.0  # boot estimate, as finish
        out["usd_total"] = round(out["usd_run"] + out["usd_cold"], 5)
        return {"state": "succeeded", **out}

    return web


@app.local_entrypoint()
def prefetch_weights():
    """modal run modal/frameloop_audio.py::prefetch_weights  (CPU box, metered by wall clock; writes the spend ledger line)."""
    t0 = time.time()
    r = prefetch.remote()
    wall = time.time() - t0
    print(r["size"], r["dirs"], sep="\n")
    _ledger("prefetch_weights (cpu=2, 4 GiB)", guard_usd=None, job_usd=round(wall * CPU_BOX_USD_PER_SEC, 5), source="wall clock x CPU box rate")


def _ledger(item: str, guard_usd, job_usd, source: str):
    import json

    p = Path(__file__).parent.parent / "out" / "spend" / "ledger.jsonl"
    p.parent.mkdir(parents=True, exist_ok=True)
    with open(p, "a") as f:
        f.write(json.dumps({"time": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "app": APP_NAME, "item": item,
                            "guardUsd": guard_usd, "jobUsd": job_usd, "source": source}) + "\n")


@app.local_entrypoint()
def guard_selftest(out_dir: str = "out/p5-sound"):
    """modal run modal/frameloop_audio.py::guard_selftest  (an ephemeral copy of this app, one L4 start)
    1. a real Composer start + a 10 s bed: metered from container start, beats come back, the FLAC is saved
    2. the selftest pool (load always fails): calls refused, the caller stops the app after 2 failed calls;
       the real app's failure counter is untouched
    Prints GUARD SELF-TEST PASSED / FAILED and appends one ledger line."""
    import json as _json

    d = _meter()
    for k in (f"disabled:{APP_NAME}-selftest", f"fails:{APP_NAME}-selftest"):
        d.pop(k, None)
    os.environ.setdefault("MODAL_CLI", os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".venv-modal", "bin", "modal"))
    t0 = time.time()
    checks = {}
    wd_real = Watchdog([APP_NAME], cap_usd=0.15, prior_usd=0.0, usd_per_sec=AUDIO_USD_PER_SEC, scaledown=SCALEDOWN, app_id=app.app_id, on_halt="raise")
    out = {}
    try:
        out = wd_real.call(Composer().compose.remote, ("instrumental film score, no vocals, warm piano and soft strings, 90 bpm", 10.0, 90), 0.10, "real compose")
    except GuardStop:
        raise
    except Exception as e:  # noqa: BLE001
        print(f"real compose failed: {type(e).__name__}: {str(e)[:300]}")
    finally:
        wd_real.close()
    _, rows = container_spend([APP_NAME], since=t0 - 5)
    checks["real start metered from container start"] = any(r.get("state") in ("ready", "stopped") for r in rows) and bool(out.get("audio_b64"))
    checks["beats came back"] = len(out.get("beats", [])) >= 8
    if out.get("audio_b64"):
        os.makedirs(out_dir, exist_ok=True)
        Path(out_dir, "selftest-bed.flac").write_bytes(base64.b64decode(out["audio_b64"]))
        print(f"bed: {out_dir}/selftest-bed.flac  bpm {out.get('bpm')}  beats {len(out.get('beats', []))}  seconds {out.get('seconds')}")
    real_fails_before = int(d.get(f"fails:{APP_NAME}", 0))
    wd = Watchdog([f"{APP_NAME}-selftest"], cap_usd=0.10, prior_usd=0.0, usd_per_sec=AUDIO_USD_PER_SEC, scaledown=SCALEDOWN, app_id=app.app_id, on_halt="raise")
    refused = 0
    try:
        for i in range(3):
            try:
                wd.call(Composer(selftest=True).compose.remote, ("x", 5.0), 0.001, f"selftest call {i + 1}")
            except GuardStop:
                raise
            except Exception as e:  # noqa: BLE001
                refused += "guard self-test: forced load failure" in str(e)
    except GuardStop:
        pass
    checks["failed calls refused with the load error"] = refused >= 1 and wd.failed_calls >= 2
    checks["caller stopped the app after 2 failed calls"] = bool(wd.halted) and "2 failed calls" in wd.halted
    checks["real app's failure counter untouched"] = int(d.get(f"fails:{APP_NAME}", 0)) == real_fails_before
    total, _ = container_spend([APP_NAME, f"{APP_NAME}-selftest"], since=t0 - 5)
    for k in (f"disabled:{APP_NAME}-selftest", f"fails:{APP_NAME}-selftest"):
        d.pop(k, None)
    print(_json.dumps(checks, indent=1))
    print(f"worst-case cost of this self-test: ${total:.4f}")
    _ledger("guard_selftest (1 L4 start + 10 s bed)", guard_usd=round(total, 5), job_usd=None, source="guard meter")
    print("GUARD SELF-TEST PASSED" if all(checks.values()) else "GUARD SELF-TEST FAILED")
