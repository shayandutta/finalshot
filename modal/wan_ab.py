"""
Wan 2.2 quality A/B (2026-11-22, approved by the owner, cap $1.50): the same Ridge at Dawn keyframes at
several size/step settings, to pick a "preview" and a "final" setting.

An EPHEMERAL app ("frameloop-wan-ab"), separate from the deployed frameloop-video: same image (so
the same diffusers build, from Modal's image cache), same weights volume (read offline, nothing is
downloaded), same Wan22 load code (Wan2.2-I2V-A14B + Lightning 4-step LoRAs, CPU offload, VAE
tiling). Every setting uses the same weights, so ONE container loads once and runs all clips warm;
the load is reported separately.

Guard: Metered (container-start metering + heartbeats, exit hook), gpu_kwargs(test=True):
max_containers=1, retries=0, timeouts; the driver goes through guard.Watchdog (cap, 2 failed calls
-> modal app stop) and skips a clip itself when the estimate would cross the cap, so finished clips
are kept.

Run (from modal/):  modal run wan_ab.py --kf-dir <dir with shot_keyframe-s{1,2,3}.png> --out <dir>
"""
import base64
import json
import os
import time

import modal

from frameloop_video import CONTAINER_USD_PER_SEC, LIGHTNING_DIR, LIGHTNING_REPO, WAN_REPO, _encode, _image, image, weights
from guard import Metered, Watchdog, gpu_kwargs

APP_NAME = "frameloop-wan-ab"
app = modal.App(APP_NAME)
ab_image = image.add_local_python_source("frameloop_video")  # mounted at start; the built layers are the deployed app's

LIGHT = " Light, the same throughout the shot: Deep indigo sky with a faint amber glow on the horizon before sunrise, casting sharp cold light."
SHOTS = {
    "s1": "The vast silent mountain range at first light; the camera holds still.",
    "s2": "She climbs up the steep rock towards the summit, left hand reaching for the next hold.",
    "s3": "She pulls herself onto the summit edge and looks out at the sunrise over the range.",
}
# name -> (width, height, steps, first guess of generation seconds per 5 s clip; bake-off: 720p 4 steps ~125 s)
SETTINGS = {
    "A_1280x720_4st": (1280, 720, 4, 130.0),
    "B_832x480_4st": (832, 480, 4, 60.0),
    "C_1280x720_8st": (1280, 720, 8, 250.0),
}
# s2 for every setting first, then the rest, cheapest settings first; C s3 before C s1 (s1 barely moves)
ORDER = [("A_1280x720_4st", "s2"), ("B_832x480_4st", "s2"), ("C_1280x720_8st", "s2"),
         ("A_1280x720_4st", "s1"), ("A_1280x720_4st", "s3"), ("B_832x480_4st", "s1"), ("B_832x480_4st", "s3"),
         ("C_1280x720_8st", "s3"), ("C_1280x720_8st", "s1")]
SECONDS, SEED = 5.0, 4242
COLD_GUESS_S = 45 + 75  # boot + load (bake-off: load 72 s)


@app.cls(image=ab_image, volumes={"/weights": weights}, memory=98304,
         **gpu_kwargs(gpu="H100", timeout=1800, test=True, scaledown=30, startup_timeout=900))
class WanAB(Metered):
    app_name, usd_per_sec = APP_NAME, CONTAINER_USD_PER_SEC

    @modal.enter()
    def load(self):
        self.guarded_load(self._load)

    @modal.exit()
    def stop(self):
        self.mark_stopped()

    def _load(self):
        os.environ["HF_HUB_OFFLINE"] = "1"  # cached weights only: a miss fails instead of downloading
        import torch
        from diffusers import WanImageToVideoPipeline

        t0 = time.time()
        # same as frameloop_video.Wan22._load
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
    def generate(self, image_b64: str, prompt: str, seconds: float, width: int, height: int, steps: int, seed: int) -> dict:
        self.ready()
        import torch

        t0 = time.time()
        w, h = width // 16 * 16, height // 16 * 16
        frames = int(round(seconds * 16 / 4)) * 4 + 1
        out = self.pipe(image=_image(image_b64, w, h), prompt=prompt, width=w, height=h, num_frames=frames,
                        num_inference_steps=steps, guidance_scale=1.0, guidance_scale_2=1.0,
                        generator=torch.Generator("cuda").manual_seed(seed))
        t1 = time.time()
        mp4 = _encode(out.frames[0], 16, None, None)
        cold, self.cold = self.cold, False
        return {"video_b64": base64.b64encode(mp4).decode(), "gen_seconds": time.time() - t0, "denoise_decode_seconds": t1 - t0,
                "load_seconds": self.load_seconds, "container_age_s": self.age(), "cold": cold, "frames": frames, "size": [w, h]}


@app.local_entrypoint()
def main(kf_dir: str, out: str, cap: float = 1.50, only: str = ""):
    os.makedirs(os.path.join(out, "raw"), exist_ok=True)
    rate = CONTAINER_USD_PER_SEC
    wd = Watchdog([APP_NAME], cap_usd=cap, prior_usd=0.0, usd_per_sec=rate, scaledown=30, app_id=app.app_id)
    m = WanAB()
    measured: dict = {}
    results = []
    order = [o for o in ORDER if not only or f"{o[0]}:{o[1]}" in only.split(",")]
    t_start = time.time()
    for name, shot in order:
        w, h, steps, guess = SETTINGS[name]
        gen = measured.get(name, guess)
        est = (gen + 15 + (COLD_GUESS_S if not results else 0)) * rate  # + transfer; + the cold start for the first call
        spent = wd.spent()
        rec = {"setting": name, "shot": shot, "width": w, "height": h, "steps": steps}
        if spent + est > cap - 0.05:
            rec.update(skipped=f"budget: ~${spent:.3f} spent + ~${est:.3f} next > cap ${cap} - $0.05 margin")
            print(json.dumps(rec), flush=True)
            results.append(rec)
            continue
        kf = open(os.path.join(kf_dir, f"shot_keyframe-{shot}.png"), "rb").read()
        c0 = time.time()
        r = wd.call(m.generate.remote, (base64.b64encode(kf).decode(), SHOTS[shot] + LIGHT, SECONDS, w, h, steps, SEED), est, f"{name} {shot}")
        wall = time.time() - c0
        path = os.path.join(out, "raw", f"{name}-{shot}.mp4")
        with open(path, "wb") as f:
            f.write(base64.b64decode(r.pop("video_b64")))
        measured[name] = r["gen_seconds"]
        rec.update(file=path, call_wall_s=round(wall, 1), gen_s=round(r["gen_seconds"], 1), denoise_decode_s=round(r["denoise_decode_seconds"], 1),
                   load_s=round(r["load_seconds"], 1), container_age_s=round(r["container_age_s"], 1), cold=r["cold"], frames=r["frames"],
                   out_seconds=r["frames"] / 16, usd_gen=round(r["gen_seconds"] * rate, 4), guard_spent_after=round(wd.spent(), 4))
        print(json.dumps(rec), flush=True)
        results.append(rec)
        with open(os.path.join(out, "results.json"), "w") as f:
            json.dump({"rate_usd_per_s": rate, "seed": SEED, "seconds": SECONDS, "t_start": t_start, "results": results}, f, indent=1)
    final = wd.spent()
    wd.close()
    with open(os.path.join(out, "results.json"), "w") as f:
        json.dump({"rate_usd_per_s": rate, "seed": SEED, "seconds": SECONDS, "t_start": t_start, "t_end": time.time(),
                   "watchdog_spent_usd": round(final, 4), "results": results}, f, indent=1)
    print(f"done: watchdog ~${final:.4f} (max of meter and wall clock, incl. 30 s scaledown), cap ${cap}")
