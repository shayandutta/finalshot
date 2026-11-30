"""
4b Wan camera-control test (the owner, filmmaking upgrade 2026-11-23, cap $2): does a real camera-control model move the
camera better than camera words in the prompt? Same keyframes as 4a (out/wan-motion/inputs), pairs of clips:

  camera  alibaba-pai/Wan2.2-Fun-A14B-Control-Camera @ da1f119d (base Wan-AI/Wan2.2-I2V-A14B), run with VideoX-Fun's
          Wan2_2FunControlPipeline; the camera path is a CameraCtrl/RealEstate10K pose file from VideoX-Fun's asset/
          folder, turned into per-pixel Plucker ray embeddings (videox_fun.data.process_pose_file) that go in as
          control_camera_video. 832x480, 49 frames @ 16 fps (3 s, as 4a), Flow_Unipc 20 steps, CFG 5, shift 3
          (VideoX-Fun's 480p advice), seed 4242.
  prompt  today's Wan (Wan2.2-I2V-A14B-Diffusers + Lightning high 1.0 / low 1.0, 4 steps, CFG 1, 1280x720), the
          same prompt (the "Camera: ..." sentence replaced by our WAN_MOVE wording for the preset) and no camera input.
Motion = mean optical flow per frame pair (OpenCV Farneback, CPU function, as 4a).

Licences (read from the licence texts on 2026-11-23, before use):
  VideoX-Fun code, LICENSE @ 32f7582451c1f716e67158500de7506999a41f0b (pyproject: license = { file = "LICENSE" }):
      "Apache License
       Version 2.0, January 2004
       http://www.apache.org/licenses/"
      "2. Grant of Copyright License. Subject to the terms and conditions of this License, each Contributor hereby
       grants to You a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable copyright license to
       reproduce, prepare Derivative Works of, publicly display, publicly perform, sublicense, and distribute the
       Work and such Derivative Works in Source or Object form."   -> commercial-OK.
  Weights, HF card alibaba-pai/Wan2.2-Fun-A14B-Control-Camera @ da1f119d: metadata "license: apache-2.0";
      README_en.md: "This project is licensed under the [Apache License (Version 2.0)](https://github.com/modelscope/
      modelscope/blob/master/LICENSE)."; README.md: "本项目采用 [Apache License (Version 2.0)]". RISK: the weight repo has
      no LICENSE file, and VideoX-Fun issue #524 (open, unanswered on 2026-11-23) asks the authors to confirm
      commercial use of exactly these weights. Fine for this test; confirm before shipping.
  VideoX-Fun runs only inside this Modal test image (git clone at a pinned commit); nothing is vendored into the app.

Camera presets (our Shot Spec enum, packages/shared/src/shotSpec.ts CAMERA_PRESETS) -> VideoX-Fun pose file, CAMERA_CODES
below. VideoX-Fun's "Pan" presets are camera TRANSLATIONS (truck / pedestal, asset files move the w2c translation
column; comfyui/camera_utils.py: "Pan Left": angle 0, T [1,0,0]), not rotations, so pan_*/tilt_* are approximations.

Run (from modal/; MODAL_CLI = the modal binary, the guard's stop path needs it):
  modal run wan_camera.py::prefetch      # CPU box: ~71 GB of Fun-Camera weights -> volume, then imports VideoX-Fun and
                                         # builds one Plucker embedding (catches dependency breakage before any GPU time)
  modal run wan_camera.py --inputs <main repo>/out/wan-motion/inputs --out <main repo>/out/wan-camera --cap 2.0
  (--pairs "desert-s2:push_in,desert-s2:pan_right,..." picks other shots/presets; --only-camera skips the prompt-only clips)
"""
import base64
import json
import os
import re
import time

import modal

from frameloop_video import CONTAINER_USD_PER_SEC, LIGHTNING_DIR, LIGHTNING_REPO, WAN_REPO, _encode, _image, image, weights
from guard import Metered, Watchdog, gpu_kwargs

APP_NAME = "frameloop-wan-camera"
app = modal.App(APP_NAME)

VXF_COMMIT = "32f7582451c1f716e67158500de7506999a41f0b"  # VideoX-Fun main, 2026-11-19
VXF_DIR = "/opt/VideoX-Fun"
CAM_REPO, CAM_REV = "alibaba-pai/Wan2.2-Fun-A14B-Control-Camera", "da1f119dcf5626b2fa41219ce42ac175752f3892"
CAM_DIR = "/cam/Wan2.2-Fun-A14B-Control-Camera"
cam_weights = modal.Volume.from_name("frameloop-camera-weights", create_if_missing=True)

# VideoX-Fun at a pinned commit + its requirements (torch pinned to the project's 2.6.0); local sources LAST.
# cam_base (no local sources) is shared with the deployable film app modal/frameloop_wancam.py (same layers, same cache).
cam_base = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0")
    .pip_install("torch==2.6.0", "torchvision==0.21.0")
    .run_commands(
        f"git init -q {VXF_DIR} && cd {VXF_DIR} && git remote add origin https://github.com/aigc-apps/VideoX-Fun.git"
        f" && git fetch -q --depth 1 origin {VXF_COMMIT} && git checkout -q FETCH_HEAD",
        f"pip install -r {VXF_DIR}/requirements.txt torch==2.6.0 torchvision==0.21.0 huggingface_hub",
    )
    .env({"PYTHONPATH": VXF_DIR, "HF_HOME": "/cam/hf", "HF_HUB_ENABLE_HF_TRANSFER": "0"})
)
cam_image = cam_base.add_local_python_source("frameloop_video", "guard")  # this file imports both at the top
prompt_image = image.add_local_python_source("frameloop_video")
flow_image = (modal.Image.debian_slim(python_version="3.11").pip_install("opencv-python-headless==4.10.0.84", "numpy<2.1")
              .add_local_python_source("frameloop_video", "guard"))

# Shot Spec preset -> (VideoX-Fun asset pose file or "STATIC" / None, how close it is). Keep in step with shotSpec.ts.
CAMERA_CODES = {
    "static": ("STATIC", "exact: identity poses (camera_utils 'Static')"),
    "push_in": ("Zoom_In", "exact: dolly in (T z -2 x 1.5)"),
    "pull_out": ("Zoom_Out", "exact: dolly out"),
    "pan_left": ("Pan_Left", "approx: truck left (translation, not a yaw)"),
    "pan_right": ("Pan_Right", "approx: truck right (translation, not a yaw)"),
    "tilt_up": ("Pan_Up", "approx: pedestal up (translation, not a pitch)"),
    "tilt_down": ("Pan_Down", "approx: pedestal down (translation, not a pitch)"),
    "crane_up": ("Pan_Up", "close: pedestal up = a crane rise without the arc"),
    "tracking": (None, "unsupported as one preset: needs the subject's direction (truck Pan_Left/Pan_Right)"),
    "orbit": (None, "unsupported: no orbit preset (ACW/CW in camera_utils are rolls)"),
    "handheld": (None, "unsupported: no shake preset"),
    "drone": (None, "unsupported: no aerial preset"),
}
# also asked about but not in our enum: crane_down -> Pan_Down (pedestal down); fast_push_in -> Zoom_In at double pace
# (every 2nd pose of the 81-pose file); combos Pan_Left_Up / Pan_Right_Up / *_Down exist in asset/.

# WAN_MOVE from packages/shared/src/shotSpec.ts (copied: Python only on the model side)
WAN_MOVE = {
    "static": "Static locked-off camera on a tripod, the frame does not move",
    "push_in": "The camera pushes in slowly and steadily toward the subject",
    "pull_out": "The camera pulls back slowly and steadily, revealing more of the place",
    "pan_left": "The camera pans slowly to the left",
    "pan_right": "The camera pans slowly to the right",
    "tilt_up": "The camera tilts slowly upward",
    "tilt_down": "The camera tilts slowly downward",
    "tracking": "The camera tracks smoothly alongside the subject at the same pace",
    "orbit": "The camera orbits slowly around the subject",
    "handheld": "Handheld camera with a slight natural sway",
    "crane_up": "The camera rises slowly on a crane",
    "drone": "Aerial drone shot, flying slowly and steadily",
}

# camera-control settings
CAM_W, CAM_H = 832, 480
CAM_STEPS, CAM_CFG, CAM_SHIFT = 20, 5.0, 3
CAM_NEG = "Twisted body, limb deformities, text captions, comic, static, ugly, error, messy code."  # the example's English one
SEED = 4242
DEFAULT_PAIRS = "desert-s2:push_in,reader-lavender:push_in,desert-s2:pan_right,reader-lavender:pan_right"

# first guesses (seconds). Camera: 4a d_no_lightning measured 147.6 s for 20 CFG steps at 832x480 x 49 frames (results.json);
# +15% for VideoX-Fun's pipeline (NOT MEASURED). Cold: 45 s boot + ~71 GB from the volume incl. an 11 GB .pth T5 (4a's
# diffusers load of ~70 GB: 82.8 s) -> guess 160 s. Prompt-only: 4a a_today 91.7 / 89.9 s gen, load 82.8 s.
CAM_GEN_GUESS_S, CAM_COLD_S = 170.0, 45 + 160
PROMPT_GEN_GUESS_S, PROMPT_COLD_S = 92.0, 45 + 83
CALL_OVERHEAD_S, SCALEDOWN = 15, 30


def camera_prompt(prompt: str, preset: str) -> str:
    """The shot's prompt with its "Camera: ..." sentence replaced by the preset's wording (both variants get it)."""
    move = f"Camera: {WAN_MOVE[preset]}. "
    return re.sub(r"^Camera:[^.]*\.\s*", move, prompt) if prompt.startswith("Camera:") else move + prompt


def pose_lines(preset: str, frames: int) -> list:
    """Pose rows for `frames` frames at the preset's native pace (the first N of VideoX-Fun's 81-pose file)."""
    code, _ = CAMERA_CODES[preset]
    if code is None:
        raise ValueError(f"{preset}: no camera-control preset ({CAMERA_CODES[preset][1]})")
    src = "Zoom_In" if code == "STATIC" else code
    rows = [r.split() for r in open(os.path.join(VXF_DIR, "asset", f"{src}.txt")).read().splitlines()[1:] if r.strip()]
    if code == "STATIC":
        rows = [rows[0]] * len(rows)  # frame 0 of every file is the identity pose
    rows = (rows + [rows[-1]] * frames)[:frames]
    return [" ".join([str(i)] + r[1:]) for i, r in enumerate(rows)]


@app.function(image=cam_image, volumes={"/cam": cam_weights}, timeout=2 * 3600, cpu=2, memory=8192, retries=0)
def prefetch():
    from huggingface_hub import snapshot_download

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
    print(f"{CAM_REPO}@{CAM_REV[:8]} ready", flush=True)
    _smoke()


@app.function(image=cam_image, cpu=2, memory=8192, timeout=600, retries=0)
def check():
    """CPU-only: VideoX-Fun imports + one Plucker embedding (run after any image change, before GPU time)."""
    _smoke()


def _smoke():
    import tempfile

    from omegaconf import OmegaConf
    from videox_fun.data import process_pose_file
    from videox_fun.models import AutoencoderKLWan, Wan2_2Transformer3DModel, WanT5EncoderModel  # noqa: F401
    from videox_fun.pipeline import Wan2_2FunControlPipeline  # noqa: F401
    from videox_fun.utils import FlowUniPCMultistepScheduler, apply_gpu_memory_mode, get_image_to_video_latent, save_videos_grid  # noqa: F401

    cfg = OmegaConf.load(os.path.join(VXF_DIR, "config/wan2.2/wan_civitai_i2v.yaml"))
    with tempfile.NamedTemporaryFile("w", suffix=".txt") as f:
        f.write("\n" + "\n".join(pose_lines("push_in", 49)) + "\n")
        f.flush()
        emb = process_pose_file(f.name, CAM_W, CAM_H)
    print(f"smoke ok: boundary {cfg['transformer_additional_kwargs'].get('boundary')}, plucker {tuple(emb.shape)}", flush=True)


@app.function(image=flow_image, cpu=2, memory=2048, timeout=300, retries=0)
def flow_stats(mp4: bytes) -> dict:
    import tempfile

    import cv2
    import numpy as np

    with tempfile.NamedTemporaryFile(suffix=".mp4") as f:
        f.write(mp4)
        f.flush()
        cap = cv2.VideoCapture(f.name)
        prev, mags = None, []
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            h, w = frame.shape[:2]
            g = cv2.cvtColor(cv2.resize(frame, (320, round(320 * h / w))), cv2.COLOR_BGR2GRAY)
            if prev is not None:
                fl = cv2.calcOpticalFlowFarneback(prev, g, None, 0.5, 3, 15, 3, 5, 1.2, 0)
                mags.append(float(np.mean(np.linalg.norm(fl, axis=2))))
            prev = g
    if not mags:
        return {"flow_mean": None, "flow_p90": None}
    return {"flow_mean": round(float(np.mean(mags)), 3), "flow_p90": round(float(np.percentile(mags, 90)), 3), "pairs": len(mags)}


@app.cls(image=cam_image, volumes={"/cam": cam_weights}, memory=98304,
         **gpu_kwargs(gpu="H100", timeout=1800, test=True, scaledown=SCALEDOWN, startup_timeout=900))
class WanCamera(Metered):
    app_name, usd_per_sec = APP_NAME, CONTAINER_USD_PER_SEC

    @modal.enter()
    def load(self):
        self.guarded_load(self._load)

    @modal.exit()
    def stop(self):
        self.mark_stopped()

    def _load(self):
        # follows examples/wan2.2_fun/predict_v2v_control_camera.py at VXF_COMMIT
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
    def generate(self, image_b64: str, prompt: str, preset: str, seconds: float, seed: int) -> dict:
        self.ready()
        import tempfile

        import torch
        from videox_fun.data import process_pose_file
        from videox_fun.utils import get_image_to_video_latent, save_videos_grid

        frames = int(round(seconds * 16 / 4)) * 4 + 1
        with tempfile.TemporaryDirectory() as d:
            start, pose, out = (os.path.join(d, n) for n in ("start.png", "pose.txt", "out.mp4"))
            _image(image_b64, CAM_W, CAM_H).save(start)
            with open(pose, "w") as f:
                f.write("\n" + "\n".join(pose_lines(preset, frames)) + "\n")  # line 1 is the (unused) source header
            video, mask, _ = get_image_to_video_latent(start, None, video_length=frames, sample_size=[CAM_H, CAM_W])
            cam = process_pose_file(pose, CAM_W, CAM_H)[:frames].permute([3, 0, 1, 2]).unsqueeze(0)
            t0 = time.time()
            with torch.no_grad():
                sample = self.pipe(prompt, num_frames=frames, negative_prompt=CAM_NEG, height=CAM_H, width=CAM_W,
                                   generator=torch.Generator(device="cuda").manual_seed(seed), guidance_scale=CAM_CFG,
                                   num_inference_steps=CAM_STEPS, video=video, mask_video=mask, control_video=None,
                                   control_camera_video=cam, ref_image=None, boundary=self.boundary, shift=CAM_SHIFT).videos
            t1 = time.time()
            save_videos_grid(sample, out, fps=16)
            mp4 = open(out, "rb").read()
        cold, self.cold = self.cold, False
        return {"video_b64": base64.b64encode(mp4).decode(), "gen_seconds": t1 - t0, "load_seconds": self.load_seconds,
                "container_age_s": self.age(), "cold": cold, "frames": frames, "size": [CAM_W, CAM_H]}


@app.cls(image=prompt_image, volumes={"/weights": weights}, memory=98304,
         **gpu_kwargs(gpu="H100", timeout=1800, test=True, scaledown=SCALEDOWN, startup_timeout=900))
class WanPromptOnly(Metered):
    """Today's Wan (4a variant a): Lightning high 1.0 + low 1.0, 4 steps, CFG 1, 1280x720."""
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
        os.environ["HF_HUB_OFFLINE"] = "1"
        self.pipe = WanImageToVideoPipeline.from_pretrained(WAN_REPO, torch_dtype=torch.bfloat16)
        self.pipe.load_lora_weights(LIGHTNING_REPO, weight_name=f"{LIGHTNING_DIR}/high_noise_model.safetensors", adapter_name="lightning")
        self.pipe.load_lora_weights(LIGHTNING_REPO, weight_name=f"{LIGHTNING_DIR}/low_noise_model.safetensors", adapter_name="lightning_2",
                                    load_into_transformer_2=True)
        self.pipe.set_adapters(["lightning", "lightning_2"], adapter_weights=[1.0, 1.0])
        self.pipe.enable_model_cpu_offload()
        self.pipe.vae.enable_tiling()
        self.load_seconds = time.time() - t0
        self.cold = True

    @modal.method()
    def generate(self, image_b64: str, prompt: str, seconds: float, seed: int) -> dict:
        self.ready()
        import torch

        w, h = 1280, 720
        frames = int(round(seconds * 16 / 4)) * 4 + 1
        t0 = time.time()
        out = self.pipe(image=_image(image_b64, w, h), prompt=prompt, width=w, height=h, num_frames=frames,
                        num_inference_steps=4, guidance_scale=1.0, guidance_scale_2=1.0,
                        generator=torch.Generator("cuda").manual_seed(seed))
        t1 = time.time()
        mp4 = _encode(out.frames[0], 16, None, None)
        cold, self.cold = self.cold, False
        return {"video_b64": base64.b64encode(mp4).decode(), "gen_seconds": t1 - t0, "load_seconds": self.load_seconds,
                "container_age_s": self.age(), "cold": cold, "frames": frames, "size": [w, h]}


def plan_estimate(n_pairs: int, prompt_only: bool = True) -> dict:
    """$ for n pairs: one cold camera container + n clips, then one cold prompt-only container + n clips, + idle."""
    r = CONTAINER_USD_PER_SEC
    cam = (CAM_COLD_S + n_pairs * (CAM_GEN_GUESS_S + CALL_OVERHEAD_S) + SCALEDOWN) * r
    pro = (PROMPT_COLD_S + n_pairs * (PROMPT_GEN_GUESS_S + CALL_OVERHEAD_S) + SCALEDOWN) * r if prompt_only else 0.0
    return {"camera": round(cam, 3), "prompt_only": round(pro, 3), "total": round(cam + pro, 3)}


@app.local_entrypoint()
def main(inputs: str, out: str, cap: float = 2.0, pairs: str = DEFAULT_PAIRS, only_camera: bool = False):
    if not os.environ.get("MODAL_CLI"):
        raise SystemExit("set MODAL_CLI to the modal binary: the guard's stop path needs it")
    os.makedirs(os.path.join(out, "raw"), exist_ok=True)
    spec = {s["name"]: s for s in json.load(open(os.path.join(inputs, "inputs.json")))}
    plan = [tuple(p.split(":")) for p in pairs.split(",") if p]
    for shot, preset in plan:
        if shot not in spec or CAMERA_CODES.get(preset, (None,))[0] is None:
            raise SystemExit(f"{shot}:{preset}: unknown shot or no camera-control preset")
    rate = CONTAINER_USD_PER_SEC
    print(f"plan {len(plan)} pairs, estimate {plan_estimate(len(plan), not only_camera)} (cap ${cap})", flush=True)
    wd = Watchdog([APP_NAME], cap_usd=cap, prior_usd=0.0, usd_per_sec=rate, scaledown=SCALEDOWN, app_id=app.app_id)
    results: list = []

    def save(final=None):
        doc = {"rate_usd_per_s": rate, "seed": SEED, "camera_settings": {"size": [CAM_W, CAM_H], "steps": CAM_STEPS, "cfg": CAM_CFG,
               "shift": CAM_SHIFT, "sampler": "Flow_Unipc", "videox_fun": VXF_COMMIT, "weights": f"{CAM_REPO}@{CAM_REV}"},
               "prompt_settings": "Wan2.2 I2V + Lightning 1.0/1.0, 4 steps, CFG 1, 1280x720", "cap": cap, "results": results}
        if final is not None:
            doc["watchdog_spent_usd"] = round(final, 4)
        json.dump(doc, open(os.path.join(out, "results.json"), "w"), indent=1)

    def run(kind, shot, preset, call, est):
        s = spec[shot]
        rec = {"kind": kind, "shot": shot, "preset": preset, "code": CAMERA_CODES[preset][0], "prompt": camera_prompt(s["prompt"], preset)}
        path = os.path.join(out, "raw", f"{shot}--{preset}--{kind}.mp4")
        if os.path.exists(path):  # made by an earlier run: keep it, only measure it
            mp4 = open(path, "rb").read()
            rec.update(file=path, reused=True)
        else:
            img = base64.b64encode(open(os.path.join(inputs, s["image"]), "rb").read()).decode()
            c0 = time.time()
            try:
                r = wd.call(call, (img, rec["prompt"]), est, f"{kind} {shot} {preset}")
            except Exception as e:  # noqa: BLE001  one failure stops this kind (no blind re-run of a paid failure)
                rec["error"] = f"{type(e).__name__}: {str(e)[:300]}"
                print(json.dumps(rec), flush=True)
                results.append(rec)
                save()
                return False
            mp4 = base64.b64decode(r.pop("video_b64"))
            with open(path, "wb") as f:
                f.write(mp4)
            rec.update(file=path, wall_s=round(time.time() - c0, 1), gen_s=round(r["gen_seconds"], 1), load_s=round(r["load_seconds"], 1),
                       cold=r["cold"], frames=r["frames"], size=r["size"], usd_gen=round(r["gen_seconds"] * rate, 4),
                       guard_spent_after=round(wd.spent(), 4))
        try:
            rec.update(flow_stats.remote(mp4))
        except Exception as e:  # noqa: BLE001  the metric must never lose a paid clip
            rec["flow_error"] = str(e)[:200]
        print(json.dumps(rec), flush=True)
        results.append(rec)
        save()
        return True

    # phase 1: camera-control clips. Take a pair only if its camera clip AND the prompt-only partners of every pair so
    # far still fit under the cap (so no camera clip is left without its side-by-side).
    cam, made, cam_gen, cam_cold = WanCamera(), [], CAM_GEN_GUESS_S, True
    for shot, preset in plan:
        n = len(made) + 1
        est = (cam_gen + CALL_OVERHEAD_S + (CAM_COLD_S if cam_cold else 0)) * rate
        later = 0.0 if only_camera else (PROMPT_COLD_S + n * (PROMPT_GEN_GUESS_S + CALL_OVERHEAD_S) + 2 * SCALEDOWN) * rate
        spent = wd.spent()
        if spent + est + later > cap - 0.05:
            results.append({"kind": "camera", "shot": shot, "preset": preset,
                            "skipped": f"budget: ~${spent:.3f} + ~${est:.3f} + prompt-only ~${later:.3f} > cap ${cap} - $0.05"})
            print(json.dumps(results[-1]), flush=True)
            continue
        ok = run("camera", shot, preset, lambda img, p, pr=preset, sh=shot: cam.generate.remote(img, p, pr, float(spec[sh]["seconds"]), SEED), est)
        if not ok:
            break
        made.append((shot, preset))
        last = results[-1]
        if "gen_s" in last:
            cam_gen, cam_cold = last["gen_s"], False

    # phase 2: the prompt-only partner of every camera clip that was made
    if not only_camera:
        po, po_gen, po_cold = WanPromptOnly(), PROMPT_GEN_GUESS_S, True
        for shot, preset in made:
            est = (po_gen + CALL_OVERHEAD_S + (PROMPT_COLD_S if po_cold else 0)) * rate
            spent = wd.spent()
            if spent + est > cap - 0.05:
                results.append({"kind": "prompt", "shot": shot, "preset": preset, "skipped": f"budget: ~${spent:.3f} + ~${est:.3f} > cap ${cap} - $0.05"})
                print(json.dumps(results[-1]), flush=True)
                continue
            if not run("prompt", shot, preset, lambda img, p, sh=shot: po.generate.remote(img, p, float(spec[sh]["seconds"]), SEED), est):
                break
            if "gen_s" in results[-1]:
                po_gen, po_cold = results[-1]["gen_s"], False

    final = wd.spent()
    wd.close()
    save(final)
    print(f"done: watchdog ~${final:.4f}, cap ${cap}")
