"""
frameloop video on Modal (QUICKSTART_MASTERPLAN Q8 step 2).

Two image-to-video models on an H100, weights cached in a Modal Volume, one authenticated web
endpoint for the worker (submit -> call id; poll result). Containers stay warm 5 minutes after
the last clip (a film's clips land in that window) and then scale to zero.

  a) ltx2   Lightricks LTX-2 + distilled LoRA (8 steps, CFG 1), with audio
            licence: code Apache-2.0; weights "LTX-2 Community License" (commercial terms unconfirmed)
  b) wan22  Wan2.2-I2V-A14B + Wan2.2-Lightning 4-step LoRA (high/low noise), Apache-2.0

and keyframes on an L4: klein4b  FLUX.2 [klein] 4B, Apache-2.0, Cloudflare's settings (A3 step 1)

Deploy:   modal deploy modal/frameloop_video.py            (pnpm modal:deploy)
Prefetch: modal run modal/frameloop_video.py::prefetch     (downloads weights on a cheap CPU box)
"""
import base64
import io
import os
import tempfile
import time

import modal

from guard import GuardStop, Metered, Watchdog, _meter, container_spend, count_running, gpu_kwargs

app = modal.App("frameloop-video")
weights = modal.Volume.from_name("frameloop-weights", create_if_missing=True)
H100_USD_PER_SEC = 0.001097  # modal.com/pricing, 2026-11-20
# what a second of one of these containers really costs: H100 + 96 GB of memory (+ a little CPU),
# from the billing report of the 2026-11-20 bake-off ($2.86 H100 + $0.32 memory)
CONTAINER_USD_PER_SEC = 0.00123
# a cold container also pays the boot (image + ~70 GB of weights read from the volume) before load
BOOT_SECONDS = 45

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "git")
    .pip_install(
        "torch==2.6.0", "transformers>=4.51", "accelerate>=1.4", "sentencepiece", "ftfy", "peft>=0.15",
        "imageio[ffmpeg]", "av", "huggingface_hub[hf_transfer]", "fastapi[standard]", "pillow",
        # LTX-2 and Wan2.2 pipelines need a recent diffusers; pin to a commit after the bake-off
        "diffusers @ git+https://github.com/huggingface/diffusers@main",
    )
    .env({"HF_HOME": "/weights/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1"})
    .add_local_python_source("guard")  # the budget guard (modal/guard.py), in every container
)

APP_NAME = "frameloop-video"
VIDEO_STARTUP_TIMEOUT = 900  # boot + ~70 GB of weights; slower than this counts as a failed start

LTX_REPO = "Lightricks/LTX-2"
WAN_REPO = "Wan-AI/Wan2.2-I2V-A14B-Diffusers"
LIGHTNING_REPO = "lightx2v/Wan2.2-Lightning"
LIGHTNING_DIR = "Wan2.2-I2V-A14B-4steps-lora-rank64-Seko-V1"
KLEIN_REPO = "black-forest-labs/FLUX.2-klein-4B"  # Apache-2.0, the same model Cloudflare serves as flux-2-klein-4b
# engine B (Shayan 2026-11-23, contact sheet row B): the undistilled base, Apache-2.0 ("This model is licensed under the
# https://www.apache.org/licenses/LICENSE-2.0"; "Outputs can be used for commercial purposes"), ~2 MP, 50 steps, CFG 4
KLEIN_BASE_REPO = "black-forest-labs/FLUX.2-klein-base-4B"
KLEIN_BASE_STEPS, KLEIN_BASE_CFG = 50, 3.0  # 4.0 cooked colour/skin with long prompts (2026-11-23)
# an L40S container second: GPU $0.000542 + 32 GiB + 4 cores (modal.com/pricing, 2026-11-21)
KLEIN_BASE_USD_PER_SEC = 0.000542 + 32 * 0.00000222 + 4 * 0.0000131
# an L4 container second: GPU $0.000222 + 24 GiB x $0.00000222 + 2 cores x $0.0000131 (modal.com/pricing, 2026-11-21)
KLEIN_USD_PER_SEC = 0.000222 + 24 * 0.00000222 + 2 * 0.0000131  # L4; the A10 fallback is ~$0.000085/s more
KLEIN_BOOT_SECONDS = 20  # smaller image boot + ~16 GB of weights (measured in the smoke test)


@app.function(image=image, volumes={"/weights": weights}, timeout=3 * 3600, cpu=4, memory=16384)
def prefetch(which: str = "all"):
    """Download weights into the volume on a CPU container (no H100 time spent waiting on downloads)."""
    from huggingface_hub import snapshot_download

    def fetch(repo, **kw):
        # Modal's shared IPs hit Hugging Face's anonymous rate limit (429): wait and retry; already
        # downloaded files are skipped on retry. Save to the volume after every repo.
        for attempt in range(12):
            try:
                snapshot_download(repo, **kw)
                weights.commit()
                print(f"downloaded {repo}", flush=True)
                return
            except Exception as e:  # noqa: BLE001
                if "429" not in str(e) and "rate limit" not in str(e).lower():
                    raise
                wait = 30 * (attempt + 1)
                print(f"{repo}: Hugging Face rate limit, retrying in {wait}s", flush=True)
                time.sleep(wait)
        raise RuntimeError(f"{repo}: still rate limited after 12 tries")

    if which in ("all", "ltx2"):
        fetch(LTX_REPO, allow_patterns=["*.json", "*.txt", "*.model", "tokenizer/*", "text_encoder/*", "transformer/*",
                                        "vae/*", "audio_vae/*", "vocoder/*", "connectors/*", "scheduler/*",
                                        "ltx-2-19b-distilled-lora-384.safetensors"])
    if which in ("all", "klein4b"):
        fetch(KLEIN_REPO)
    if which in ("all", "kleinbase4b"):
        fetch(KLEIN_BASE_REPO)
    if which in ("all", "wan22"):
        fetch(WAN_REPO)
        fetch(LIGHTNING_REPO, allow_patterns=[f"{LIGHTNING_DIR}/*.safetensors"])


def _image(b64: str, width: int, height: int):
    from PIL import Image

    img = Image.open(io.BytesIO(base64.b64decode(b64))).convert("RGB")
    # cover-crop to the target aspect, then resize
    tw, th = width, height
    scale = max(tw / img.width, th / img.height)
    img = img.resize((round(img.width * scale), round(img.height * scale)), Image.LANCZOS)
    left, top = (img.width - tw) // 2, (img.height - th) // 2
    return img.crop((left, top, left + tw, top + th))


# memory: CPU offload keeps the idle parts (text encoder, the other expert) in host RAM
@app.cls(image=image, volumes={"/weights": weights}, memory=98304,
         **gpu_kwargs(gpu="H100", timeout=1800, test=False, max_containers=1, scaledown=60, startup_timeout=VIDEO_STARTUP_TIMEOUT))
class Ltx2(Metered):
    app_name, usd_per_sec = APP_NAME, CONTAINER_USD_PER_SEC

    @modal.enter()
    def load(self):
        self.guarded_load(self._load)

    @modal.exit()
    def stop(self):
        self.mark_stopped()

    def _load(self):
        import torch
        from diffusers import LTX2ImageToVideoPipeline

        t0 = time.time()
        self.pipe = LTX2ImageToVideoPipeline.from_pretrained(LTX_REPO, torch_dtype=torch.bfloat16)
        self.pipe.load_lora_weights(LTX_REPO, weight_name="ltx-2-19b-distilled-lora-384.safetensors", adapter_name="distilled")
        self.pipe.set_adapters(["distilled"], adapter_weights=[1.0])
        if hasattr(self.pipe, "vae") and hasattr(self.pipe.vae, "enable_tiling"):
            self.pipe.vae.enable_tiling()
        # 19B transformer + 12B Gemma text encoder don't both fit next to 720p activations on 80 GB:
        # each part moves to the GPU only while it runs
        self.pipe.enable_model_cpu_offload()
        self.load_seconds = time.time() - t0
        self.cold = True  # the first clip in this container pays its start-up

    def _take_cold(self) -> bool:
        cold, self.cold = self.cold, False
        return cold

    @modal.method()
    def generate(self, image_b64: str, prompt: str, seconds: float, width: int, height: int, seed: int) -> dict:
        self.ready()
        import torch
        from diffusers.pipelines.ltx2.utils import DISTILLED_SIGMA_VALUES

        t0 = time.time()
        w, h = width // 32 * 32, height // 32 * 32  # LTX-2: multiples of 32
        frames = int(round(seconds * 24 / 8)) * 8 + 1  # 8k + 1 frames at 24 fps
        out = self.pipe(image=_image(image_b64, w, h), prompt=prompt, width=w, height=h, num_frames=frames, frame_rate=24.0,
                        # distilled: its own 8-step schedule, no CFG / STG / modality guidance
                        sigmas=DISTILLED_SIGMA_VALUES, guidance_scale=1.0, stg_scale=0.0, modality_scale=1.0, guidance_rescale=0.0,
                        audio_guidance_scale=1.0, audio_stg_scale=0.0, audio_modality_scale=1.0, audio_guidance_rescale=0.0,
                        generator=torch.Generator("cuda").manual_seed(seed))
        video = out.frames[0]
        audio = getattr(out, "audio", None)
        mp4 = _encode(video, 24, audio, getattr(getattr(self.pipe, "vocoder", None), "config", None))
        return {"video_b64": base64.b64encode(mp4).decode(), "gen_seconds": time.time() - t0, "load_seconds": self.load_seconds, "cold": self._take_cold(),
                "model": "ltx2-distilled", "audio": audio is not None}


@app.cls(image=image, volumes={"/weights": weights}, memory=98304,
         **gpu_kwargs(gpu="H100", timeout=1800, test=False, max_containers=1, scaledown=60, startup_timeout=VIDEO_STARTUP_TIMEOUT))
class Wan22(Metered):
    app_name, usd_per_sec = APP_NAME, CONTAINER_USD_PER_SEC

    @modal.enter()
    def load(self):
        self.guarded_load(self._load)

    @modal.exit()
    def stop(self):
        self.mark_stopped()

    def _load(self):
        import torch
        from diffusers import WanImageToVideoPipeline

        t0 = time.time()
        self.pipe = WanImageToVideoPipeline.from_pretrained(WAN_REPO, torch_dtype=torch.bfloat16)
        # Lightning 4-step LoRA: one for the high-noise expert (transformer), one for the low-noise expert (transformer_2)
        self.pipe.load_lora_weights(LIGHTNING_REPO, weight_name=f"{LIGHTNING_DIR}/high_noise_model.safetensors", adapter_name="lightning")
        self.pipe.load_lora_weights(LIGHTNING_REPO, weight_name=f"{LIGHTNING_DIR}/low_noise_model.safetensors", adapter_name="lightning_2",
                                    load_into_transformer_2=True)
        self.pipe.set_adapters(["lightning", "lightning_2"], adapter_weights=[1.0, 1.0])
        # both experts + UMT5 (~70 GB) left no room for 720p activations (OOM at 73 GB): the high- and
        # low-noise experts run one after the other, so only the running one sits on the GPU
        self.pipe.enable_model_cpu_offload()
        self.pipe.vae.enable_tiling()
        self.load_seconds = time.time() - t0
        self.cold = True  # the first clip in this container pays its start-up

    def _take_cold(self) -> bool:
        cold, self.cold = self.cold, False
        return cold

    @modal.method()
    def generate(self, image_b64: str, prompt: str, seconds: float, width: int, height: int, seed: int) -> dict:
        self.ready()
        import torch

        t0 = time.time()
        w, h = width // 16 * 16, height // 16 * 16
        frames = int(round(seconds * 16 / 4)) * 4 + 1  # Wan2.2 A14B: 16 fps, 4k + 1 frames
        out = self.pipe(image=_image(image_b64, w, h), prompt=prompt, width=w, height=h, num_frames=frames,
                        num_inference_steps=4, guidance_scale=1.0, guidance_scale_2=1.0,
                        generator=torch.Generator("cuda").manual_seed(seed))
        mp4 = _encode(out.frames[0], 16, None, None)
        return {"video_b64": base64.b64encode(mp4).decode(), "gen_seconds": time.time() - t0, "load_seconds": self.load_seconds, "cold": self._take_cold(),
                "model": "wan22-lightning", "audio": False}

    @modal.method()
    def generate_flf(self, first_b64: str, last_b64: str, prompt: str, seconds: float, width: int, height: int, seed: int) -> dict:
        """Part 3 morph bridge (Shayan 2026-11-23: deploy approved, cap $1 first test): Wan2.2 first-last-frame on the same
        weights (the pipeline's last_image), 1-2 s from A's last frame to B's first frame."""
        self.ready()
        import torch

        t0 = time.time()
        w, h = width // 16 * 16, height // 16 * 16
        frames = int(round(min(max(seconds, 1.0), 2.0) * 16 / 4)) * 4 + 1
        out = self.pipe(image=_image(first_b64, w, h), last_image=_image(last_b64, w, h), prompt=prompt, width=w, height=h, num_frames=frames,
                        num_inference_steps=4, guidance_scale=1.0, guidance_scale_2=1.0,
                        generator=torch.Generator("cuda").manual_seed(seed))
        mp4 = _encode(out.frames[0], 16, None, None)
        return {"video_b64": base64.b64encode(mp4).decode(), "gen_seconds": time.time() - t0, "load_seconds": self.load_seconds, "cold": self._take_cold(),
                "model": "wan22-flf-lightning", "audio": False, "frames": frames}


@app.cls(image=image, volumes={"/weights": weights}, memory=24576, cpu=2,
         **gpu_kwargs(gpu=["L4", "A10"], timeout=600, test=False, max_containers=1, scaledown=30, startup_timeout=300))
class Klein4b(Metered):
    """Keyframes: FLUX.2 [klein] 4B with Cloudflare's settings (fixed 4 steps, guidance 1.0, the worker's
    size and seed, up to 4 reference images <= 512 px), so results compare with the Cloudflare baseline.
    4B transformer + Qwen3 text encoder (~17 GB bf16) fit an L4's 24 GB without offload.
    selftest=True: a separate container pool whose load always fails, metered under its own name, so the
    guard's self-test can never disable the real app."""

    usd_per_sec = KLEIN_USD_PER_SEC
    selftest: bool = modal.parameter(default=False)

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
        import torch
        from diffusers import Flux2KleinPipeline

        if self.selftest:
            raise ImportError("guard self-test: forced load failure")
        t0 = time.time()
        self.pipe = Flux2KleinPipeline.from_pretrained(KLEIN_REPO, torch_dtype=torch.bfloat16).to("cuda")
        self.load_seconds = time.time() - t0
        self.cold = True

    @modal.method()
    def generate(self, images_b64: list, prompt: str, width: int, height: int, seed: int) -> dict:
        self.ready()
        import torch
        from PIL import Image

        t0 = time.time()
        refs = [Image.open(io.BytesIO(base64.b64decode(b))).convert("RGB") for b in images_b64[:4]]
        w, h = width // 16 * 16, height // 16 * 16
        out = self.pipe(prompt=prompt, image=refs or None, width=w, height=h, num_inference_steps=4, guidance_scale=1.0,
                        generator=torch.Generator("cuda").manual_seed(seed))
        buf = io.BytesIO()
        out.images[0].save(buf, format="PNG")
        cold, self.cold = self.cold, False
        return {"image_b64": base64.b64encode(buf.getvalue()).decode(), "gen_seconds": time.time() - t0, "load_seconds": self.load_seconds,
                "cold": cold, "model": "flux2-klein-4b", "usd_per_sec": KLEIN_USD_PER_SEC, "boot_seconds": KLEIN_BOOT_SECONDS}


def _encode(frames, fps: int, audio, vocoder_config) -> bytes:
    """Frames (+ optional audio) -> H.264/AAC mp4 bytes."""
    from diffusers.utils import export_to_video

    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(d, "out.mp4")
        if audio is not None:
            try:
                from diffusers.pipelines.ltx2.export_utils import encode_video

                rate = getattr(vocoder_config, "output_sampling_rate", 24000) if vocoder_config else 24000
                encode_video(frames, fps=fps, audio=audio[0].float().cpu(), audio_sample_rate=rate, output_path=path)
            except Exception:
                export_to_video(frames, path, fps=fps)
        else:
            export_to_video(frames, path, fps=fps)
        with open(path, "rb") as f:
            return f.read()


MODELS = {"ltx2": Ltx2, "wan22": Wan22}
@app.cls(image=image, volumes={"/weights": weights}, memory=32768, cpu=4,
         **gpu_kwargs(gpu=["L40S", "A100-40GB"], timeout=900, test=False, max_containers=1, scaledown=60, startup_timeout=300))
class KleinBase4b(Metered):
    """Keyframes, engine B: FLUX.2 [klein] base 4B (undistilled), ~2 MP, 50 steps, CFG 4, up to 4 refs <= 512 px."""

    usd_per_sec = KLEIN_BASE_USD_PER_SEC
    app_name = APP_NAME

    @modal.enter()
    def load(self):
        self.guarded_load(self._load)

    @modal.exit()
    def stop(self):
        self.mark_stopped()

    def _load(self):
        import torch
        from diffusers import Flux2KleinPipeline

        t0 = time.time()
        self.pipe = Flux2KleinPipeline.from_pretrained(KLEIN_BASE_REPO, torch_dtype=torch.bfloat16).to("cuda")
        self.load_seconds = time.time() - t0
        self.cold = True

    @modal.method()
    def generate(self, images_b64: list, prompt: str, width: int, height: int, seed: int) -> dict:
        self.ready()
        import torch
        from PIL import Image

        t0 = time.time()
        refs = [Image.open(io.BytesIO(base64.b64decode(b))).convert("RGB") for b in images_b64[:4]]
        w, h = width // 16 * 16, height // 16 * 16
        out = self.pipe(prompt=prompt, image=refs or None, width=w, height=h, num_inference_steps=KLEIN_BASE_STEPS,
                        guidance_scale=KLEIN_BASE_CFG, generator=torch.Generator("cuda").manual_seed(seed))
        buf = io.BytesIO()
        out.images[0].save(buf, format="PNG")
        cold, self.cold = self.cold, False
        gen = time.time() - t0
        return {"image_b64": base64.b64encode(buf.getvalue()).decode(), "gen_seconds": gen, "load_seconds": self.load_seconds,
                "cold": cold, "model": "flux2-klein-base-4b", "usd_per_sec": KLEIN_BASE_USD_PER_SEC,
                "usd_total": round(gen * KLEIN_BASE_USD_PER_SEC, 5)}


IMAGE_MODELS = {"klein4b": Klein4b, "kleinbase4b": KleinBase4b}


@app.function(image=image, timeout=600)
@modal.asgi_app(requires_proxy_auth=True)
def api():
    """POST /submit -> {call_id}; GET /result/{call_id} -> running | succeeded (+mp4) | failed. Proxy-auth protected."""
    from fastapi import FastAPI, HTTPException
    from pydantic import BaseModel

    web = FastAPI()

    class Job(BaseModel):
        model: str
        image_b64: str = ""
        images_b64: list[str] = []
        prompt: str
        seconds: float = 5
        width: int = 1280
        height: int = 720
        seed: int = 0

    @web.post("/submit")
    def submit(job: Job):
        if job.model in IMAGE_MODELS:
            call = IMAGE_MODELS[job.model]().generate.spawn(job.images_b64, job.prompt, job.width, job.height, job.seed)
            return {"call_id": call.object_id, "submitted_at": time.time()}
        cls = MODELS.get(job.model)
        if not cls:
            raise HTTPException(400, f"unknown model {job.model}")
        call = cls().generate.spawn(job.image_b64, job.prompt, job.seconds, job.width, job.height, job.seed)
        return {"call_id": call.object_id, "submitted_at": time.time()}

    class FlfJob(BaseModel):
        first_b64: str
        last_b64: str
        prompt: str
        seconds: float = 1.5
        width: int = 1280
        height: int = 720
        seed: int = 0

    @web.post("/submit_flf")
    def submit_flf(job: FlfJob):
        call = Wan22().generate_flf.spawn(job.first_b64, job.last_b64, job.prompt, job.seconds, job.width, job.height, job.seed)
        return {"call_id": call.object_id, "submitted_at": time.time()}

    @web.get("/usage")
    def usage(since: float = 0.0):
        """Budget guard: worst-case GPU $ of this app's containers started since `since` (unix s), from
        container start (meter + heartbeats), so callers can stop on real GPU time."""
        total, rows = container_spend([APP_NAME], since=since)
        return {"usd": round(total, 4), "containers": len(rows), "running": count_running(rows)}

    @web.post("/cancel/{call_id}")
    def cancel(call_id: str):
        """Part D "Cancel film": stop a submitted call (its container stops working on it; the guard still meters it)."""
        try:
            modal.FunctionCall.from_id(call_id).cancel()
        except Exception as e:  # noqa: BLE001
            return {"cancelled": False, "error": str(e)[:300]}
        return {"cancelled": True}

    @web.get("/result/{call_id}")
    def result(call_id: str):
        call = modal.FunctionCall.from_id(call_id)
        try:
            out = call.get(timeout=0)
        except TimeoutError:
            return {"state": "running"}
        except Exception as e:  # noqa: BLE001
            return {"state": "failed", "error": str(e)[:500]}
        # Modal $ for this clip: its generation, plus the container start-up if it was the first clip
        # (boot + model load). The 60 s idle minute after the last clip is in the plan estimate.
        rate, boot = out.get("usd_per_sec", CONTAINER_USD_PER_SEC), out.get("boot_seconds", BOOT_SECONDS)
        out["usd_gen"] = round(out["gen_seconds"] * rate, 5)
        out["usd_load"] = round((out["load_seconds"] + boot) * rate, 5) if out.get("cold") else 0.0
        out["usd_total"] = round(out["usd_gen"] + out["usd_load"], 5)
        return {"state": "succeeded", **out}

    return web


@app.local_entrypoint()
def smoke_klein(n: int = 3):
    """modal run modal/frameloop_video.py::smoke_klein  -> n keyframes, timings and $ (A3 step 1 check)."""
    import json

    k = Klein4b()
    total = 0.0
    for i in range(n):
        out = k.generate.remote([], "Photograph of a woman in a red raincoat mid-step on a wet neon-lit street at night, 35mm film look",
                                1024, 1024, i)
        rate = out["usd_per_sec"]
        usd = out["gen_seconds"] * rate + ((out["load_seconds"] + out["boot_seconds"]) * rate if out["cold"] else 0)
        total += usd
        os.makedirs("out/klein-smoke", exist_ok=True)
        with open(f"out/klein-smoke/{i}.png", "wb") as f:
            f.write(base64.b64decode(out["image_b64"]))
        print(json.dumps({"i": i, "gen_s": round(out["gen_seconds"], 2), "load_s": round(out["load_seconds"], 1), "cold": out["cold"], "usd": round(usd, 5)}))
    print(f"total ~${total:.4f} (+ {30} s warm window)")


@app.local_entrypoint()
def guard_selftest():
    """modal run modal/frameloop_video.py::guard_selftest  (~$0.02, an ephemeral copy of this app, L4 only)
    1. a real klein start + image: metered from container start under frameloop-video, state ready
    2. the selftest klein pool (load always fails): 1st call refused, 2nd call refused -> the caller stops
       the app (modal app stop) and the guard reports it; the real app's failure counter is untouched
    Prints GUARD SELF-TEST PASSED / FAILED."""
    import json as _json

    d = _meter()
    for k in (f"disabled:{APP_NAME}-selftest", f"fails:{APP_NAME}-selftest"):
        d.pop(k, None)
    os.environ.setdefault("MODAL_CLI", os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".venv-modal", "bin", "modal"))
    t0 = time.time()
    checks = {}
    # 1. success path
    out = Klein4b().generate.remote([], "Photograph of a red bicycle leaning on a white wall, 35mm film look", 512, 512, 1)
    _, rows = container_spend([APP_NAME], since=t0 - 5)
    checks["real start metered from container start"] = any(r.get("state") == "ready" for r in rows) and out.get("image_b64", "") != ""
    real_fails_before = int(d.get(f"fails:{APP_NAME}", 0))
    # 2. failure path
    wd = Watchdog([f"{APP_NAME}-selftest"], cap_usd=0.10, prior_usd=0.0, usd_per_sec=KLEIN_USD_PER_SEC, scaledown=30, app_id=app.app_id, on_halt="raise")
    refused = 0
    try:
        for i in range(3):
            try:
                wd.call(Klein4b(selftest=True).generate.remote, ([], "x", 64, 64, 0), 0.001, f"selftest call {i + 1}")
            except GuardStop:
                raise
            except Exception as e:  # noqa: BLE001
                refused += "guard self-test: forced load failure" in str(e)
    except GuardStop:
        pass
    # the 2nd refusal is the one that trips the stop (GuardStop), so count it from the watchdog
    checks["failed calls refused with the load error"] = refused >= 1 and wd.failed_calls >= 2
    checks["caller stopped the app after 2 failed calls"] = bool(wd.halted) and "2 failed calls" in wd.halted
    checks["real app's failure counter untouched"] = int(d.get(f"fails:{APP_NAME}", 0)) == real_fails_before
    total, _ = container_spend([APP_NAME, f"{APP_NAME}-selftest"], since=t0 - 5)
    for k in (f"disabled:{APP_NAME}-selftest", f"fails:{APP_NAME}-selftest"):
        d.pop(k, None)
    print(_json.dumps(checks, indent=1))
    print(f"worst-case cost of this self-test: ${total:.4f}")
    print("GUARD SELF-TEST PASSED" if all(checks.values()) else "GUARD SELF-TEST FAILED")
