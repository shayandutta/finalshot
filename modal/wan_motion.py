"""
4a Wan motion fix (the owner, filmmaking upgrade 2026-11-23, cap $2): the same 3 keyframes under 4 variants, to pick the
setting that stops Wan's "slow-motion" look.

  a  today:      Lightning high 1.0 + low 1.0, 4 steps, CFG 1
  b  CFG on high: Lightning high 0.7 + low 1.0, 8 steps, CFG 3.0 on the high-noise expert (low CFG 1)
  c  slow-mo fix: rzgar/Wan2.2_I2V_LightX2V_Slow-Mo_Fix (licence label "apache-2.0", extracted from
                  lightx2v/Wan2.2-Distill-Models, Apache-2.0) high 1.0 + low 1.0, 4 steps, CFG 1
  d  no Lightning: LoRAs off, 20 steps, CFG 3.5 both experts, ONE shot at 832x480 (full-res would cost ~$1/clip)

Motion = mean optical flow (OpenCV Farneback on 320 px-wide grey frames, px per frame pair) measured in the container,
plus p90; an EPHEMERAL app ("frameloop-wan-motion") on the budget guard (Metered, test pool, Watchdog cap, skip a clip
when the estimate would cross the cap). Same image layers/weights as frameloop-video.

Run (from modal/):  modal run wan_motion.py --inputs <dir with inputs.json + pngs> --out <dir> --cap 2.0
"""
import base64
import json
import os
import time

import modal

from frameloop_video import CONTAINER_USD_PER_SEC, LIGHTNING_DIR, LIGHTNING_REPO, WAN_REPO, _encode, _image, image, weights
from guard import Metered, Watchdog, gpu_kwargs

APP_NAME = "frameloop-wan-motion"
app = modal.App(APP_NAME)
MOTIONFIX_REPO = "rzgar/Wan2.2_I2V_LightX2V_Slow-Mo_Fix"
MOTIONFIX_HIGH, MOTIONFIX_LOW = "wan2.2_i2v_lightx2v_motion_fix_high.safetensors", "wan2.2_i2v_lightx2v_motion_fix_low.safetensors"
motion_image = image.add_local_python_source("frameloop_video")
# optical flow runs on a small CPU box (the GPU image ends with local files, so no pip step can follow them)
flow_image = (modal.Image.debian_slim(python_version="3.11").pip_install("opencv-python-headless==4.10.0.84", "numpy<2.1")
              .add_local_python_source("frameloop_video", "guard"))  # this file imports both at the top

# variant -> (adapters + weights or None for LoRAs off, steps, cfg high, cfg low, size, first guess gen s per 3 s clip)
VARIANTS = {
    "a_today": ({"lightning": 1.0, "lightning_2": 1.0}, 4, 1.0, 1.0, (1280, 720), 80.0),
    "c_slowmofix": ({"motionfix": 1.0, "motionfix_2": 1.0}, 4, 1.0, 1.0, (1280, 720), 80.0),
    "b_cfg_high": ({"lightning": 0.7, "lightning_2": 1.0}, 8, 3.0, 1.0, (1280, 720), 240.0),
    "d_no_lightning": (None, 20, 3.5, 3.5, (832, 480), 350.0),
}
# the desert shot under every variant first (a full comparison on one shot), then the others while the cap allows
ORDER = [(v, "desert-s2") for v in ("a_today", "c_slowmofix", "b_cfg_high", "d_no_lightning")] + \
        [(v, s) for s in ("reader-lavender", "umbrella-birch") for v in ("a_today", "c_slowmofix", "b_cfg_high")]
SEED = 4242
COLD_GUESS_S = 45 + 120  # boot + load (bake-off: load ~72 s) + the slow-mo fix LoRA download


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


@app.cls(image=motion_image, volumes={"/weights": weights}, memory=98304,
         **gpu_kwargs(gpu="H100", timeout=1800, test=True, scaledown=30, startup_timeout=900))
class WanMotion(Metered):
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
        from huggingface_hub import hf_hub_download

        t0 = time.time()
        # the slow-mo fix LoRA is not on the volume yet: download it (small), then everything else offline
        os.environ["HF_HUB_OFFLINE"] = "0"
        hi = hf_hub_download(MOTIONFIX_REPO, MOTIONFIX_HIGH)
        lo = hf_hub_download(MOTIONFIX_REPO, MOTIONFIX_LOW)
        os.environ["HF_HUB_OFFLINE"] = "1"
        self.pipe = WanImageToVideoPipeline.from_pretrained(WAN_REPO, torch_dtype=torch.bfloat16)
        self.pipe.load_lora_weights(LIGHTNING_REPO, weight_name=f"{LIGHTNING_DIR}/high_noise_model.safetensors", adapter_name="lightning")
        self.pipe.load_lora_weights(LIGHTNING_REPO, weight_name=f"{LIGHTNING_DIR}/low_noise_model.safetensors", adapter_name="lightning_2",
                                    load_into_transformer_2=True)
        # ComfyUI-format file: LoRA pairs + extra full-weight "diff" keys diffusers can't load -> keep the LoRA pairs
        # (+ their alphas) only; if even that fails, variant c is skipped and a/b/d still run
        self.motionfix_ok, self.motionfix_note = False, ""
        try:
            from safetensors.torch import load_file

            def lora_only(path):
                sd = load_file(path)
                keep = {k: v for k, v in sd.items() if "lora_" in k or (k.endswith(".alpha") and any(k[:-6] + x in sd for x in (".lora_down.weight", ".lora_A.weight")))}
                return keep, len(sd) - len(keep)
            hsd, hdrop = lora_only(hi)
            lsd, ldrop = lora_only(lo)
            self.pipe.load_lora_weights(hsd, adapter_name="motionfix")
            self.pipe.load_lora_weights(lsd, adapter_name="motionfix_2", load_into_transformer_2=True)
            self.motionfix_ok, self.motionfix_note = True, f"loaded LoRA pairs only; dropped {hdrop} high / {ldrop} low non-LoRA keys"
        except Exception as e:  # noqa: BLE001
            self.motionfix_note = f"slow-mo fix LoRA not loadable in diffusers: {str(e)[:200]}"
        self.pipe.enable_model_cpu_offload()
        self.pipe.vae.enable_tiling()
        self.load_seconds = time.time() - t0
        self.cold = True

    @modal.method()
    def generate(self, image_b64: str, prompt: str, seconds: float, variant: str, seed: int) -> dict:
        self.ready()
        import torch

        adapters, steps, cfg_hi, cfg_lo, (width, height), _ = VARIANTS[variant]
        if variant == "c_slowmofix" and not self.motionfix_ok:
            return {"skipped": self.motionfix_note}
        if adapters is None:
            self.pipe.disable_lora()
        else:
            self.pipe.enable_lora()
            self.pipe.set_adapters(list(adapters), adapter_weights=list(adapters.values()))
        t0 = time.time()
        w, h = width // 16 * 16, height // 16 * 16
        frames = int(round(seconds * 16 / 4)) * 4 + 1
        out = self.pipe(image=_image(image_b64, w, h), prompt=prompt, width=w, height=h, num_frames=frames,
                        num_inference_steps=steps, guidance_scale=cfg_hi, guidance_scale_2=cfg_lo,
                        generator=torch.Generator("cuda").manual_seed(seed))
        t1 = time.time()
        mp4 = _encode(out.frames[0], 16, None, None)
        cold, self.cold = self.cold, False
        return {"video_b64": base64.b64encode(mp4).decode(), "gen_seconds": t1 - t0, "load_seconds": self.load_seconds,
                "container_age_s": self.age(), "cold": cold, "frames": frames, "size": [w, h],
                **({"note": self.motionfix_note} if variant == "c_slowmofix" else {})}


@app.local_entrypoint()
def main(inputs: str, out: str, cap: float = 2.0, only: str = ""):
    os.makedirs(os.path.join(out, "raw"), exist_ok=True)
    if not os.environ.get("MODAL_CLI"):
        raise SystemExit("set MODAL_CLI to the modal binary: the guard's stop path needs it")
    spec = {s["name"]: s for s in json.load(open(os.path.join(inputs, "inputs.json")))}
    rate = CONTAINER_USD_PER_SEC
    wd = Watchdog([APP_NAME], cap_usd=cap, prior_usd=0.0, usd_per_sec=rate, scaledown=30, app_id=app.app_id)
    m = WanMotion()
    measured: dict = {}
    results = []
    order = [o for o in ORDER if not only or f"{o[0]}:{o[1]}" in only.split(",")]
    for variant, shot in order:
        gen = measured.get(variant, VARIANTS[variant][5])
        est = (gen + 15 + (COLD_GUESS_S if not results else 0)) * rate
        spent = wd.spent()
        rec = {"variant": variant, "shot": shot}
        if spent + est > cap - 0.05:
            rec["skipped"] = f"budget: ~${spent:.3f} spent + ~${est:.3f} next > cap ${cap} - $0.05"
            print(json.dumps(rec), flush=True)
            results.append(rec)
            continue
        s = spec[shot]
        done = os.path.join(out, "raw", f"{shot}--{variant}.mp4")
        if os.path.exists(done):  # made by an earlier run: keep it, only measure it
            rec.update(file=done, reused=True)
            try:
                rec.update(flow_stats.remote(open(done, "rb").read()))
            except Exception as e:  # noqa: BLE001
                rec["flow_error"] = str(e)[:200]
            print(json.dumps(rec), flush=True)
            results.append(rec)
            continue
        img = base64.b64encode(open(os.path.join(inputs, s["image"]), "rb").read()).decode()
        c0 = time.time()
        r = wd.call(m.generate.remote, (img, s["prompt"], float(s["seconds"]), variant, SEED), est, f"{variant} {shot}")
        if "skipped" in r:
            rec["skipped"] = r["skipped"]
            print(json.dumps(rec), flush=True)
            results.append(rec)
            continue
        path = os.path.join(out, "raw", f"{shot}--{variant}.mp4")
        mp4 = base64.b64decode(r.pop("video_b64"))
        with open(path, "wb") as f:
            f.write(mp4)
        try:
            r.update(flow_stats.remote(mp4))
        except Exception as e:  # noqa: BLE001  the metric must never lose a paid clip
            r["flow_error"] = str(e)[:200]
        measured[variant] = r["gen_seconds"]
        rec.update(file=path, wall_s=round(time.time() - c0, 1), gen_s=round(r["gen_seconds"], 1), load_s=round(r["load_seconds"], 1),
                   cold=r["cold"], frames=r["frames"], size=r["size"], flow_mean=r.get("flow_mean"), flow_p90=r.get("flow_p90"),
                   usd_gen=round(r["gen_seconds"] * rate, 4), usd_per_10s=round(r["gen_seconds"] * rate * 10 / float(s["seconds"]), 3),
                   guard_spent_after=round(wd.spent(), 4))
        print(json.dumps(rec), flush=True)
        results.append(rec)
        json.dump({"rate_usd_per_s": rate, "seed": SEED, "results": results}, open(os.path.join(out, "results.json"), "w"), indent=1)
    final = wd.spent()
    wd.close()
    json.dump({"rate_usd_per_s": rate, "seed": SEED, "watchdog_spent_usd": round(final, 4), "cap": cap, "results": results},
              open(os.path.join(out, "results.json"), "w"), indent=1)
    print(f"done: watchdog ~${final:.4f}, cap ${cap}")
