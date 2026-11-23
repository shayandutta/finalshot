"""
frameloop camera-control clips on Modal (4b in films, Shayan 2026-11-23: approved, licence Apache-2.0 as listed).

Wan2.2-Fun-A14B-Control-Camera (VideoX-Fun Wan2_2FunControlPipeline) makes a shot's clip when its camera preset has
engine WAN_CAM and a pose file (packages/shared/src/shotSpec.ts CAMERA_LIBRARY[...].wanCam): push_in, pull_out,
pan_left/right, tilt_up/down, crane_up/down. Image, pinned VideoX-Fun commit, weights volume and pipeline settings come
from modal/wan_camera.py (the 4b test app; licences quoted there). Every other shot stays on frameloop-video's Wan.

One H100 container (scale to zero after 60 s, max_containers=1), on the budget guard (modal/guard.py): metered from
container start, retries=0, startup/execution timeouts, 2 failed starts disable it. One proxy-authenticated web
endpoint for the worker, like frameloop_video.py's api:
  POST /submit {image_b64, prompt, seconds, width, height, seed, move} -> {call_id}
  GET  /result/{call_id} -> running | succeeded (+ mp4 16 fps, $) | failed
  GET  /usage?since=  -> the guard meter          POST /cancel/{call_id}

Size: 832x480 (VideoX-Fun's 480p settings; the only size run in 4b) unless the request asks for more; capped at
1280x720 area, multiples of 16. 1280x720 on one H100 (memory with CFG 5 + model CPU offload, and time) is NOT MEASURED,
so the worker asks for 480p by default (WANCAM_SIZE) and the finisher upscales.

Deploy:    modal deploy modal/frameloop_wancam.py
Prefetch:  modal run modal/frameloop_wancam.py::prefetch_weights      (CPU box, ~71 GB -> frameloop-camera-weights;
           skip if modal/wan_camera.py::prefetch already filled the volume)
Check:     modal run modal/frameloop_wancam.py::check                 (CPU: VideoX-Fun imports + one Plucker embedding)
Self-test: modal run modal/frameloop_wancam.py::guard_selftest        (one cold H100 start + a 1 s push-in at 480p, then
           the always-failing pool; ~$0.45, NOT MEASURED)
"""
import base64
import os
import time
from pathlib import Path

import modal

from frameloop_video import CONTAINER_USD_PER_SEC, _image
from guard import GuardStop, Metered, Watchdog, _meter, container_spend, count_running, gpu_kwargs
from wan_camera import CAM_CFG, CAM_DIR, CAM_NEG, CAM_REPO, CAM_REV, CAM_SHIFT, CAM_STEPS, VXF_COMMIT, VXF_DIR, cam_base, cam_weights

APP_NAME = "frameloop-wancam"
app = modal.App(APP_NAME)

image = cam_base.add_local_python_source("frameloop_video", "guard", "wan_camera")
api_image = (modal.Image.debian_slim(python_version="3.11").pip_install("fastapi[standard]")
             .add_local_python_source("frameloop_video", "guard", "wan_camera"))

# Shot Spec preset -> VideoX-Fun asset pose file (keep in step with shotSpec.ts CAMERA_LIBRARY wanCam; static and the
# presets without a pose file stay on frameloop-video's Wan with camera words)
MOVES = {
    "push_in": "Zoom_In", "pull_out": "Zoom_Out", "pan_left": "Pan_Left", "pan_right": "Pan_Right",
    "tilt_up": "Pan_Up", "tilt_down": "Pan_Down", "crane_up": "Pan_Up", "crane_down": "Pan_Down",
}
DEFAULT_W, DEFAULT_H = 832, 480
MAX_AREA = 1280 * 720
MAX_SECONDS = 5.0  # 81 frames at 16 fps (Wan2.2 A14B's training length)
SCALEDOWN = 60
BOOT_SECONDS = 45  # as frameloop_video.py
STARTUP_TIMEOUT = 900  # boot + ~71 GB of weights from the volume


def clip_size(width: int, height: int) -> tuple:
    """The request's size as multiples of 16, scaled down (aspect kept) to at most 1280x720 of area."""
    w, h = max(int(width or DEFAULT_W), 16), max(int(height or DEFAULT_H), 16)
    if w * h > MAX_AREA:
        k = (MAX_AREA / (w * h)) ** 0.5
        w, h = w * k, h * k
    return max(16, int(w) // 16 * 16), max(16, int(h) // 16 * 16)


def clip_frames(seconds: float) -> int:
    """4k + 1 frames at 16 fps, 1-5 s."""
    s = min(max(float(seconds or 3.0), 1.0), MAX_SECONDS)
    return int(round(s * 16 / 4)) * 4 + 1


def pose_lines(move: str, frames: int) -> list:
    """Pose rows for `frames` frames: the first N rows of the preset's VideoX-Fun asset file (its native pace), the last
    row held when the clip is longer than the file."""
    if move not in MOVES:
        raise ValueError(f"move {move!r} has no camera-control pose file (supported: {', '.join(MOVES)})")
    rows = [r.split() for r in open(os.path.join(VXF_DIR, "asset", f"{MOVES[move]}.txt")).read().splitlines()[1:] if r.strip()]
    rows = (rows + [rows[-1]] * frames)[:frames]
    return [" ".join([str(i)] + r[1:]) for i, r in enumerate(rows)]


@app.function(image=image, volumes={"/cam": cam_weights}, timeout=2 * 3600, cpu=2, memory=8192, retries=0)
def prefetch():
    """Fun-Camera weights into the volume on a CPU box (the GPU never downloads), then the CPU smoke check."""
    from huggingface_hub import snapshot_download

    t0 = time.time()
    for attempt in range(8):
        try:
            snapshot_download(CAM_REPO, revision=CAM_REV, local_dir=CAM_DIR)
            break
        except Exception as e:  # noqa: BLE001  anonymous HF rate limit from Modal IPs: wait and retry
            print(f"{CAM_REPO}: {type(e).__name__} (try {attempt + 1}), waiting 60 s", flush=True)
            time.sleep(60)
    else:
        raise RuntimeError(f"{CAM_REPO}: download failed 8 times")
    cam_weights.commit()
    _smoke()
    return {"seconds": round(time.time() - t0, 1)}


@app.function(image=image, cpu=2, memory=8192, timeout=600, retries=0)
def check():
    """CPU only: VideoX-Fun imports + one Plucker embedding (run after any image change, before GPU time)."""
    _smoke()


def _smoke():
    import tempfile

    from videox_fun.data import process_pose_file

    # the model modules import triton kernels, which need a GPU driver: on this CPU box that import fails by design
    # (2026-11-23: "0 active drivers"); the GPU guard self-test is the real load check
    try:
        from videox_fun.models import AutoencoderKLWan, Wan2_2Transformer3DModel, WanT5EncoderModel  # noqa: F401
        from videox_fun.pipeline import Wan2_2FunControlPipeline  # noqa: F401
        print("smoke ok: model imports", flush=True)
    except RuntimeError as e:
        if "active drivers" not in str(e):
            raise
        print("smoke: model imports SKIPPED on CPU (triton needs a GPU driver); the GPU self-test checks them", flush=True)

    for move in MOVES:
        with tempfile.NamedTemporaryFile("w", suffix=".txt") as f:
            f.write("\n" + "\n".join(pose_lines(move, clip_frames(3))) + "\n")
            f.flush()
            emb = process_pose_file(f.name, DEFAULT_W, DEFAULT_H)
        print(f"smoke ok: {move} plucker {tuple(emb.shape)}", flush=True)


@app.cls(image=image, volumes={"/cam": cam_weights}, memory=98304,
         **gpu_kwargs(gpu="H100", timeout=1800, test=False, max_containers=1, scaledown=SCALEDOWN, startup_timeout=STARTUP_TIMEOUT))
class WanCam(Metered):
    """On the budget guard (CLAUDE.md). selftest=True: a separate pool whose load always fails, metered under its own name."""

    usd_per_sec = CONTAINER_USD_PER_SEC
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
        if self.selftest:
            raise ImportError("guard self-test: forced load failure")
        if not os.path.isdir(CAM_DIR) or not os.listdir(CAM_DIR):
            raise FileNotFoundError(f"no Fun-Camera weights in {CAM_DIR}: run modal run modal/frameloop_wancam.py::prefetch_weights")
        # as modal/wan_camera.py WanCamera._load (examples/wan2.2_fun/predict_v2v_control_camera.py at VXF_COMMIT)
        import torch
        from omegaconf import OmegaConf
        from videox_fun.models import AutoencoderKLWan, AutoTokenizer, Wan2_2Transformer3DModel, WanT5EncoderModel
        from videox_fun.pipeline import Wan2_2FunControlPipeline
        from videox_fun.utils import FlowUniPCMultistepScheduler, apply_gpu_memory_mode, filter_kwargs

        t0 = time.time()
        dtype = torch.bfloat16
        cfg = OmegaConf.load(os.path.join(VXF_DIR, "config/wan2.2/wan_civitai_i2v.yaml"))
        tk = cfg["transformer_additional_kwargs"]
        self.boundary = tk.get("boundary", 0.875)

        def dit(sub):
            return Wan2_2Transformer3DModel.from_pretrained(os.path.join(CAM_DIR, tk.get(sub, "transformer")),
                                                            transformer_additional_kwargs=OmegaConf.to_container(tk),
                                                            low_cpu_mem_usage=True, torch_dtype=dtype)
        low, high = dit("transformer_low_noise_model_subpath"), dit("transformer_high_noise_model_subpath")
        vae = AutoencoderKLWan.from_pretrained(os.path.join(CAM_DIR, cfg["vae_kwargs"].get("vae_subpath", "vae")),
                                               additional_kwargs=OmegaConf.to_container(cfg["vae_kwargs"])).to(dtype)
        te = cfg["text_encoder_kwargs"]
        tokenizer = AutoTokenizer.from_pretrained(os.path.join(CAM_DIR, te.get("tokenizer_subpath", "tokenizer")))
        text_encoder = WanT5EncoderModel.from_pretrained(os.path.join(CAM_DIR, te.get("text_encoder_subpath", "text_encoder")),
                                                         additional_kwargs=OmegaConf.to_container(te), low_cpu_mem_usage=True,
                                                         torch_dtype=dtype).eval()
        sk = OmegaConf.to_container(cfg["scheduler_kwargs"])
        sk["shift"] = 1  # Flow_Unipc: the shift goes to the pipeline call instead (as the example does)
        scheduler = FlowUniPCMultistepScheduler(**filter_kwargs(FlowUniPCMultistepScheduler, sk))
        self.pipe = Wan2_2FunControlPipeline(transformer=low, transformer_2=high, vae=vae, tokenizer=tokenizer,
                                             text_encoder=text_encoder, scheduler=scheduler)
        # two 14B experts in bf16 (~57 GB) + T5 (11 GB) on an 80 GB card: keep the idle parts in host RAM
        apply_gpu_memory_mode(self.pipe, "model_cpu_offload", "cuda", dtype)
        self.load_seconds = time.time() - t0
        self.cold = True

    @modal.method()
    def generate(self, image_b64: str, prompt: str, seconds: float, width: int, height: int, seed: int, move: str) -> dict:
        self.ready()
        import tempfile

        import torch
        from videox_fun.data import process_pose_file
        from videox_fun.utils import get_image_to_video_latent, save_videos_grid

        w, h = clip_size(width, height)
        frames = clip_frames(seconds)
        t0 = time.time()
        with tempfile.TemporaryDirectory() as d:
            start, pose, out = (os.path.join(d, n) for n in ("start.png", "pose.txt", "out.mp4"))
            _image(image_b64, w, h).save(start)
            with open(pose, "w") as f:
                f.write("\n" + "\n".join(pose_lines(move, frames)) + "\n")  # line 1 is the (unused) source header
            video, mask, _ = get_image_to_video_latent(start, None, video_length=frames, sample_size=[h, w])
            cam = process_pose_file(pose, w, h)[:frames].permute([3, 0, 1, 2]).unsqueeze(0)
            with torch.no_grad():
                sample = self.pipe(prompt, num_frames=frames, negative_prompt=CAM_NEG, height=h, width=w,
                                   generator=torch.Generator(device="cuda").manual_seed(int(seed)), guidance_scale=CAM_CFG,
                                   num_inference_steps=CAM_STEPS, video=video, mask_video=mask, control_video=None,
                                   control_camera_video=cam, ref_image=None, boundary=self.boundary, shift=CAM_SHIFT).videos
            save_videos_grid(sample, out, fps=16)
            mp4 = open(out, "rb").read()
        cold, self.cold = self.cold, False
        return {"video_b64": base64.b64encode(mp4).decode(), "gen_seconds": time.time() - t0, "load_seconds": self.load_seconds,
                "cold": cold, "model": "wan22-fun-a14b-control-camera", "audio": False, "move": move, "pose": MOVES[move],
                "frames": frames, "size": [w, h], "steps": CAM_STEPS, "cfg": CAM_CFG, "videox_fun": VXF_COMMIT[:12]}


@app.function(image=api_image, timeout=600)
@modal.asgi_app(requires_proxy_auth=True)
def api():
    """POST /submit -> {call_id}; GET /result/{call_id} -> running | succeeded (+mp4) | failed; GET /usage; POST /cancel."""
    from fastapi import FastAPI, HTTPException
    from pydantic import BaseModel

    web = FastAPI()

    class Job(BaseModel):
        image_b64: str
        prompt: str
        move: str
        seconds: float = 3
        width: int = DEFAULT_W
        height: int = DEFAULT_H
        seed: int = 0

    @web.post("/submit")
    def submit(job: Job):
        if job.move not in MOVES:
            raise HTTPException(400, f"move {job.move!r} has no camera-control pose file (supported: {', '.join(MOVES)})")
        call = WanCam().generate.spawn(job.image_b64, job.prompt, job.seconds, job.width, job.height, job.seed, job.move)
        return {"call_id": call.object_id, "submitted_at": time.time()}

    @web.get("/usage")
    def usage(since: float = 0.0):
        """Budget guard: worst-case GPU $ of this app's containers started since `since` (unix s), from container start."""
        total, rows = container_spend([APP_NAME], since=since, scaledown=SCALEDOWN)
        return {"usd": round(total, 4), "containers": len(rows), "running": count_running(rows)}

    @web.post("/cancel/{call_id}")
    def cancel(call_id: str):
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
        rate = CONTAINER_USD_PER_SEC
        out["usd_gen"] = round(out["gen_seconds"] * rate, 5)
        out["usd_load"] = round((out["load_seconds"] + BOOT_SECONDS) * rate, 5) if out.get("cold") else 0.0
        out["usd_total"] = round(out["usd_gen"] + out["usd_load"], 5)
        return {"state": "succeeded", **out}

    return web


def _ledger(item: str, guard_usd, job_usd, source: str):
    import json

    p = Path(__file__).parent.parent / "out" / "spend" / "ledger.jsonl"
    p.parent.mkdir(parents=True, exist_ok=True)
    with open(p, "a") as f:
        f.write(json.dumps({"time": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "app": APP_NAME, "item": item,
                            "guardUsd": guard_usd, "jobUsd": job_usd, "source": source}) + "\n")


@app.local_entrypoint()
def prefetch_weights():
    """modal run modal/frameloop_wancam.py::prefetch_weights  (CPU box, wall-clock metered; one ledger line)."""
    t0 = time.time()
    r = prefetch.remote()
    wall = time.time() - t0
    print(f"{CAM_REPO}@{CAM_REV[:8]} ready in {r['seconds']} s")
    _ledger("prefetch_weights (cpu=2, 8 GiB)", guard_usd=None, job_usd=round(wall * (2 * 0.0000131 + 8 * 0.00000222), 5),
            source="wall clock x CPU box rate")


def _test_png(w: int = 832, h: int = 480) -> bytes:
    """A plain gradient PNG (stdlib only: the local entrypoint has no PIL)."""
    import struct
    import zlib

    raw = b"".join(b"\x00" + bytes(v for x in range(w) for v in ((x * 255 // w), (y * 255 // h), 128)) for y in range(h))

    def chunk(t, data):
        return struct.pack(">I", len(data)) + t + data + struct.pack(">I", zlib.crc32(t + data) & 0xFFFFFFFF)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b"")


@app.local_entrypoint()
def guard_selftest(out_dir: str = "out/wancam", image: str = ""):
    """modal run modal/frameloop_wancam.py::guard_selftest [--image keyframe.png]  (an ephemeral copy of this app)
    1. a real WanCam start + a 1 s push-in at 832x480: metered from container start, an mp4 comes back (saved)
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
    png = open(image, "rb").read() if image else _test_png()
    wd_real = Watchdog([APP_NAME], cap_usd=0.60, prior_usd=0.0, usd_per_sec=CONTAINER_USD_PER_SEC, scaledown=SCALEDOWN, app_id=app.app_id, on_halt="raise")
    out = {}
    try:
        out = wd_real.call(WanCam().generate.remote, (base64.b64encode(png).decode(), "Camera: The camera pushes in slowly and steadily toward the subject. A quiet room.",
                                                     1.0, DEFAULT_W, DEFAULT_H, 1, "push_in"), 0.45, "real push_in 1 s")
    except GuardStop:
        raise
    except Exception as e:  # noqa: BLE001
        print(f"real clip failed: {type(e).__name__}: {str(e)[:300]}")
    finally:
        wd_real.close()
    _, rows = container_spend([APP_NAME], since=t0 - 5, scaledown=SCALEDOWN)
    checks["real start metered from container start"] = any(r.get("state") in ("ready", "stopped") for r in rows) and bool(out.get("video_b64"))
    if out.get("video_b64"):
        os.makedirs(out_dir, exist_ok=True)
        Path(out_dir, "selftest-push_in.mp4").write_bytes(base64.b64decode(out["video_b64"]))
        print(f"clip: {out_dir}/selftest-push_in.mp4  frames {out.get('frames')}  size {out.get('size')}  gen {out.get('gen_seconds', 0):.1f} s  load {out.get('load_seconds', 0):.1f} s")
    real_fails_before = int(d.get(f"fails:{APP_NAME}", 0))
    wd = Watchdog([f"{APP_NAME}-selftest"], cap_usd=0.20, prior_usd=0.0, usd_per_sec=CONTAINER_USD_PER_SEC, scaledown=SCALEDOWN, app_id=app.app_id, on_halt="raise")
    refused = 0
    try:
        for i in range(3):
            try:
                wd.call(WanCam(selftest=True).generate.remote, ("", "x", 1.0, 64, 64, 0, "push_in"), 0.001, f"selftest call {i + 1}")
            except GuardStop:
                raise
            except Exception as e:  # noqa: BLE001
                refused += "guard self-test: forced load failure" in str(e)
    except GuardStop:
        pass
    checks["failed calls refused with the load error"] = refused >= 1 and wd.failed_calls >= 2
    checks["caller stopped the app after 2 failed calls"] = bool(wd.halted) and "2 failed calls" in wd.halted
    checks["real app's failure counter untouched"] = int(d.get(f"fails:{APP_NAME}", 0)) == real_fails_before
    total, _ = container_spend([APP_NAME, f"{APP_NAME}-selftest"], since=t0 - 5, scaledown=SCALEDOWN)
    for k in (f"disabled:{APP_NAME}-selftest", f"fails:{APP_NAME}-selftest"):
        d.pop(k, None)
    print(_json.dumps(checks, indent=1))
    print(f"worst-case cost of this self-test: ${total:.4f}")
    _ledger("guard_selftest (1 H100 start + 1 s push_in 480p)", guard_usd=round(total, 5), job_usd=None, source="guard meter")
    print("GUARD SELF-TEST PASSED" if all(checks.values()) else "GUARD SELF-TEST FAILED")
