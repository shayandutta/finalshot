"""
STEP 1 keyframe-engine contact sheet (the owner, master prompt v2, 2026-11-22). Ephemeral app, on the budget guard.

Rows (same 4 shots each):
  A   klein 4B as the app runs it today: the exact prompts + references from the job records, 1024x576, 4 steps, cfg 1
  A+  klein 4B + the realism block (the owner's script text kept word for word, own place per shot, scene light)
  B   klein base 4B (undistilled, Apache-2.0) + realism, 1920x1088, 50 steps, cfg 4
  C   FireRed-Image-Edit-1.0 (20B, Apache-2.0, Qwen-Image based) + realism, 1344x768, 40 steps, true cfg 4
Columns: Lantern s1 salt flat, s3 sea cliff, s5 stone house; Desert Sunset s2 (rider in profile on the camel).

  modal run modal/frameloop_sheet.py::prefetch          (CPU box: downloads klein base + FireRed)
  modal run modal/frameloop_sheet.py --spec <spec.json> --out <dir> --cap 1.10
"""
import base64
import io
import json
import os
import time

import modal

from guard import Metered, Watchdog, gpu_kwargs

app = modal.App("frameloop-sheet")
weights = modal.Volume.from_name("frameloop-sheet-weights", create_if_missing=True)
video_weights = modal.Volume.from_name("frameloop-weights")  # klein 4B is already there (frameloop-video)

KLEIN_REPO = "black-forest-labs/FLUX.2-klein-4B"
KLEIN_BASE_REPO = "black-forest-labs/FLUX.2-klein-base-4B"
FIRERED_REPO = "FireRedTeam/FireRed-Image-Edit-1.0"

# container seconds (modal.com/pricing, 2026-11-21): GPU + memory GiB x $0.00000222 + cores x $0.0000131
L4_USD_PER_SEC = 0.000222 + 24 * 0.00000222 + 2 * 0.0000131
L40S_USD_PER_SEC = 0.000542 + 32 * 0.00000222 + 4 * 0.0000131
A100_USD_PER_SEC = 0.000694 + 96 * 0.00000222 + 4 * 0.0000131
H100_USD_PER_SEC = 0.001097 + 96 * 0.00000222 + 4 * 0.0000131
SCALEDOWN = 20

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git")
    .pip_install(
        "torch==2.6.0", "torchvision==0.21.0", "transformers>=4.51", "accelerate>=1.4", "sentencepiece", "peft>=0.15", "pillow",
        "huggingface_hub[hf_transfer]",
        "diffusers @ git+https://github.com/huggingface/diffusers@main",
    )
    .env({"HF_HOME": "/weights/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "HF_HUB_OFFLINE": "1"})
    .add_local_python_source("guard")
)
fetch_image = (
    modal.Image.debian_slim(python_version="3.11")
    .pip_install("huggingface_hub[hf_transfer]")
    .env({"HF_HOME": "/weights/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1"})
    .add_local_python_source("guard")  # this module imports guard at the top: every container needs it
)
VOLS = {"/weights": weights, "/video": video_weights}


@app.function(image=fetch_image, volumes={"/weights": weights}, timeout=2 * 3600, cpu=2, memory=4096, retries=0)
def prefetch():
    from huggingface_hub import snapshot_download

    for repo in (KLEIN_BASE_REPO, FIRERED_REPO):
        for attempt in range(8):
            try:
                snapshot_download(repo)
                break
            except Exception as e:  # anonymous HF rate limit from Modal IPs: wait and retry
                print(f"{repo}: {type(e).__name__} (try {attempt + 1}), waiting 60 s", flush=True)
                time.sleep(60)
        weights.commit()
        print(f"{repo} ready", flush=True)


def _snap(repo: str, cache_dir: str | None = None) -> str:
    from huggingface_hub import snapshot_download

    return snapshot_download(repo, local_files_only=True, cache_dir=cache_dir)


def _imgs(images_b64: list):
    from PIL import Image

    return [Image.open(io.BytesIO(base64.b64decode(b))).convert("RGB") for b in images_b64]


def _png(img) -> str:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode()


class _Sheet(Metered):
    app_name = "frameloop-sheet"

    def _meta(self, t0: float) -> dict:
        return {"gen_seconds": time.time() - t0, "load_seconds": self.load_seconds, "age_seconds": self.age(), "usd_per_sec": self.usd_per_sec}


@app.cls(**gpu_kwargs(gpu="L4", timeout=600, test=True, scaledown=SCALEDOWN, startup_timeout=600), image=image, volumes=VOLS, memory=24576, cpu=2)
class Klein(_Sheet):
    usd_per_sec = L4_USD_PER_SEC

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
        self.pipe = Flux2KleinPipeline.from_pretrained(_snap(KLEIN_REPO, "/video/hf/hub"), torch_dtype=torch.bfloat16).to("cuda")
        self.load_seconds = time.time() - t0

    @modal.method()
    def generate(self, images_b64: list, prompt: str, width: int, height: int, seed: int, steps: int, cfg: float) -> dict:
        self.ready()
        import torch

        t0 = time.time()
        out = self.pipe(prompt=prompt, image=_imgs(images_b64[:4]) or None, width=width // 16 * 16, height=height // 16 * 16,
                        num_inference_steps=steps, guidance_scale=cfg, generator=torch.Generator("cuda").manual_seed(seed))
        return {"image_b64": _png(out.images[0]), **self._meta(t0)}


@app.cls(**gpu_kwargs(gpu="L40S", timeout=900, test=True, scaledown=SCALEDOWN, startup_timeout=600), image=image, volumes=VOLS, memory=32768, cpu=4)
class KleinBase(_Sheet):
    usd_per_sec = L40S_USD_PER_SEC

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
        self.pipe = Flux2KleinPipeline.from_pretrained(_snap(KLEIN_BASE_REPO), torch_dtype=torch.bfloat16).to("cuda")
        self.load_seconds = time.time() - t0

    @modal.method()
    def generate(self, images_b64: list, prompt: str, width: int, height: int, seed: int, steps: int, cfg: float) -> dict:
        self.ready()
        import torch

        t0 = time.time()
        out = self.pipe(prompt=prompt, image=_imgs(images_b64[:4]) or None, width=width // 16 * 16, height=height // 16 * 16,
                        num_inference_steps=steps, guidance_scale=cfg, generator=torch.Generator("cuda").manual_seed(seed))
        return {"image_b64": _png(out.images[0]), **self._meta(t0)}


@app.cls(**gpu_kwargs(gpu=["A100-80GB", "H100"], timeout=900, test=True, scaledown=SCALEDOWN, startup_timeout=900), image=image, volumes=VOLS,
         memory=98304, cpu=4)
class FireRed(_Sheet):
    usd_per_sec = H100_USD_PER_SEC  # worst case of the two

    @modal.enter()
    def load(self):
        self.guarded_load(self._load)

    @modal.exit()
    def stop(self):
        self.mark_stopped()

    def _load(self):
        import torch
        from diffusers import QwenImageEditPlusPipeline

        t0 = time.time()
        self.pipe = QwenImageEditPlusPipeline.from_pretrained(_snap(FIRERED_REPO), torch_dtype=torch.bfloat16).to("cuda")
        self.pipe.set_progress_bar_config(disable=True)
        self.usd_per_sec = H100_USD_PER_SEC if "H100" in torch.cuda.get_device_name(0) else A100_USD_PER_SEC
        self.load_seconds = time.time() - t0

    @modal.method()
    def generate(self, images_b64: list, prompt: str, width: int, height: int, seed: int, steps: int, cfg: float) -> dict:
        self.ready()
        import torch

        t0 = time.time()
        out = self.pipe(image=_imgs(images_b64), prompt=prompt, negative_prompt=" ", width=width // 16 * 16, height=height // 16 * 16,
                        num_inference_steps=steps, true_cfg_scale=cfg, generator=torch.Generator("cuda").manual_seed(seed))
        return {"image_b64": _png(out.images[0]), **self._meta(t0)}


ENGINES = {"klein": Klein, "klein_base": KleinBase, "firered": FireRed}
# cold-call worst case for the watchdog's "next call" estimate (boot + load + one image)
COLD_USD = {"klein": L4_USD_PER_SEC * 150, "klein_base": L40S_USD_PER_SEC * 300, "firered": H100_USD_PER_SEC * 300}  # boot + ~57 GB load + one 30-step image


@app.local_entrypoint()
def main(spec: str, out: str, cap: float = 1.10, prior: float = 0.0, rows: str = "", cols: str = "", steps: int = 0):
    """spec.json: {"rows": [{"id", "engine", "width", "height", "steps", "cfg", "cells": [{"col", "prompt", "refs": [paths], "seed"}]}]}"""
    sp = json.load(open(spec))
    os.makedirs(out, exist_ok=True)
    want = set(r for r in rows.split(",") if r)
    # the wall-clock estimate runs at the dearest GPU among the rows being run (an H100 rate on an L4 run
    # stopped the first try in under 2 min of image build, 2026-11-22)
    rate = max(eng_rate(r["engine"]) for r in sp["rows"] if not want or r["id"] in want)
    if not os.environ.get("MODAL_CLI"):
        raise SystemExit("set MODAL_CLI to the modal binary: the guard's stop path needs it")
    wd = Watchdog(["frameloop-sheet"], cap_usd=cap, prior_usd=prior, usd_per_sec=rate, scaledown=SCALEDOWN, app_id=app.app_id)
    results = []
    try:
        for row in sp["rows"]:
            if want and row["id"] not in want:
                continue
            eng = ENGINES[row["engine"]]()
            warm = 0.0
            for c in row["cells"]:
                if cols and c["col"] not in cols.split(","):
                    continue
                if steps:
                    row["steps"] = steps
                imgs = [base64.b64encode(open(p, "rb").read()).decode() for p in c["refs"]]
                est = COLD_USD[row["engine"]] if not warm else warm * eng_rate(row["engine"]) * 1.5
                t0 = time.time()
                o = wd.call(eng.generate.remote, (imgs, c["prompt"], row["width"], row["height"], c["seed"], row["steps"], row["cfg"]), est, f"{row['id']}/{c['col']}")
                warm = o["gen_seconds"] + 2
                path = os.path.join(out, f"{row['id']}-{c['col']}.png")
                open(path, "wb").write(base64.b64decode(o["image_b64"]))
                usd_img = o["gen_seconds"] * o["usd_per_sec"]
                results.append({"row": row["id"], "col": c["col"], "wall_seconds": round(time.time() - t0, 1),
                                **{k: v for k, v in o.items() if k != "image_b64"}, "usd_gen_only": round(usd_img, 5)})
                print(f"{row['id']}/{c['col']} gen {o['gen_seconds']:.1f}s load {o['load_seconds']:.0f}s  total ~${wd.spent():.3f}", flush=True)
    finally:
        wd.close()
        json.dump({"spent_usd_worst_case": round(wd.spent(), 4), "cap": cap, "images": results}, open(os.path.join(out, "results.json"), "w"), indent=1)
        print(f"sheet done: ~${wd.spent():.3f} worst case (cap ${cap})")


def eng_rate(engine: str) -> float:
    return {"klein": L4_USD_PER_SEC, "klein_base": L40S_USD_PER_SEC, "firered": H100_USD_PER_SEC}[engine]
