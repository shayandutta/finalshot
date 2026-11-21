"""
frameloop finishing on Modal (A7): upscale to 1080p, 24 fps by frame interpolation, one grade.

One L4 container (scale to zero, 30 s warm window), weights in their own Volume, one authenticated
web endpoint for the worker (POST /submit -> call id; GET /result/{id}). Off by default in the
pipeline (FINISH_ENABLED=1 turns it on): see docs/A7_FINISHING.md.

  upscale      Real-ESRGAN x2plus           BSD-3-Clause (code and weights, github.com/xinntao/Real-ESRGAN)
  interpolate  Practical-RIFE 4.26          MIT (code; the README puts the weight links under the same MIT licence)
  grade        a 3D LUT built in finish_core.build_lut (our own curves, no reference look)
  encode       ffmpeg / libx264 (Debian package), audio copied from the input film

Deploy:   modal deploy modal/frameloop_finish.py
Prefetch: modal run modal/frameloop_finish.py::prefetch           (CPU box, ~100 MB of weights)
Bench:    modal run modal/frameloop_finish.py::bench               (A7 test; own $1 hard stop, writes out/a7/)
"""
import base64
import json
import os
import subprocess
import tempfile
import time
from pathlib import Path

import modal

app = modal.App("frameloop-finish")
weights = modal.Volume.from_name("frameloop-finish-weights", create_if_missing=True)

# modal.com/pricing, checked 2026-11-21
L4_USD_PER_SEC = 0.000222
CPU_CORE_USD_PER_SEC = 0.0000131
MEM_GIB_USD_PER_SEC = 0.00000222
GPU_CPU, GPU_MEM_GIB = 4, 16
FINISH_USD_PER_SEC = L4_USD_PER_SEC + GPU_CPU * CPU_CORE_USD_PER_SEC + GPU_MEM_GIB * MEM_GIB_USD_PER_SEC  # ~$0.00031
CPU_BOX_USD_PER_SEC = 2 * CPU_CORE_USD_PER_SEC + 4 * MEM_GIB_USD_PER_SEC  # prefetch / compare box
SCALEDOWN = 30
FINISH_TIMEOUT = 600
BUDGET_USD = 1.00  # A7 total, including prefetch, boots and idle

ESRGAN_URL = "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.1/RealESRGAN_x2plus.pth"
RIFE_GDRIVE_ID = "1gViYvvQrtETBgU1w8axZSsr7YUuw31uy"  # Practical-RIFE README: "4.26 - 2024.09.21 | Google Drive"
RIFE_REPO_COMMIT = "bbfd2ea90910789a860ea3e2b32a240cd577b75e"  # Practical-RIFE main, 2026-11-21

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "git", "unzip", "fonts-dejavu-core")
    .pip_install("torch==2.6.0", "numpy<2.3", "gdown==5.2.0", "fastapi[standard]")
    # Practical-RIFE code (MIT): the release zip's IFNet imports model.warplayer from the repo
    .run_commands(f"git clone https://github.com/hzwer/Practical-RIFE /opt/rife && cd /opt/rife && git checkout {RIFE_REPO_COMMIT}")
    .add_local_file(Path(__file__).parent / "finish_core.py", "/root/finish_core.py")
)


@app.function(image=image, volumes={"/weights": weights}, timeout=900, cpu=2, memory=4096)
def prefetch():
    """Weights into the volume on a cheap CPU box (retries on rate limits)."""
    import urllib.request

    t0 = time.time()
    os.makedirs("/weights/esrgan", exist_ok=True)
    dst = "/weights/esrgan/RealESRGAN_x2plus.pth"
    if not os.path.exists(dst):
        urllib.request.urlretrieve(ESRGAN_URL, dst + ".part")
        os.replace(dst + ".part", dst)
        weights.commit()
        print(f"downloaded {ESRGAN_URL}", flush=True)
    if not os.path.exists("/weights/rife426/train_log/flownet.pkl"):
        import gdown

        for attempt in range(6):
            try:
                gdown.download(id=RIFE_GDRIVE_ID, output="/tmp/rife.zip", quiet=True)
                break
            except Exception as e:  # noqa: BLE001  Google Drive throttles shared IPs: wait and retry
                wait = 30 * (attempt + 1)
                print(f"rife: download failed ({str(e)[:120]}), retrying in {wait}s", flush=True)
                time.sleep(wait)
        else:
            raise RuntimeError("rife: Google Drive download failed 6 times")
        subprocess.run(["rm", "-rf", "/tmp/rifez"], check=True)
        subprocess.run(["unzip", "-q", "-o", "/tmp/rife.zip", "-d", "/tmp/rifez"], check=True)
        found = subprocess.run(["find", "/tmp/rifez", "-path", "*__MACOSX*", "-prune", "-o", "-name", "flownet.pkl", "-print"], capture_output=True, text=True, check=True).stdout.split()
        if not found:
            raise RuntimeError("rife zip has no flownet.pkl")
        os.makedirs("/weights/rife426", exist_ok=True)
        subprocess.run(["rm", "-rf", "/weights/rife426/train_log"], check=True)
        subprocess.run(["cp", "-r", os.path.dirname(found[0]), "/weights/rife426/train_log"], check=True)
        # the zip ships compiled .pyc and macOS metadata: keep only the source and the weights
        subprocess.run(["rm", "-rf", "/weights/rife426/train_log/__pycache__", "/weights/rife426/train_log/.DS_Store"], check=True)
        weights.commit()
        print("downloaded Practical-RIFE 4.26", flush=True)
    listing = subprocess.run(["find", "/weights", "-type", "f", "-printf", "%s %p\n"], capture_output=True, text=True).stdout
    return {"seconds": time.time() - t0, "files": listing}


def _ffprobe(path: str) -> dict:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,width,height,r_frame_rate,nb_frames:format=duration",
                          "-of", "json", path], capture_output=True, text=True, check=True).stdout
    return json.loads(out)


def _decode(path: str, w: int, h: int):
    import numpy as np
    import torch

    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    arr = np.frombuffer(raw, dtype=np.uint8).reshape(-1, h, w, 3)
    return torch.from_numpy(arr.copy()).permute(0, 3, 1, 2)  # (N,3,H,W) uint8


@app.cls(image=image, gpu="L4", volumes={"/weights": weights}, timeout=FINISH_TIMEOUT, scaledown_window=SCALEDOWN,
         cpu=GPU_CPU, memory=GPU_MEM_GIB * 1024, max_containers=1)
class Finisher:
    @modal.enter()
    def load(self):
        import sys

        import torch

        sys.path.insert(0, "/root")
        sys.path.insert(0, "/opt/rife")  # model.warplayer for the RIFE IFNet
        import finish_core as fc

        self.enter_at = time.time()  # container is up (billing started a few seconds earlier, at boot)
        t0 = time.time()
        self.fc = fc
        self.dev = torch.device("cuda")
        self.esrgan = fc.load_esrgan("/weights/esrgan/RealESRGAN_x2plus.pth", self.dev, half=True)
        self.rife = fc.Rife("/weights/rife426", self.dev, half=False)  # fp32: flow warps are precision-sensitive, and RIFE is cheap
        self.lut = fc.build_lut(33)
        torch.backends.cudnn.benchmark = True
        self.load_seconds = time.time() - t0
        self.cold = True

    @modal.method()
    def finish(self, video_b64: str, segments: list | None = None, short_edge: int = 1080, fps: int = 24,
               upscale: bool = True, interpolate: bool = True, grade: bool = True) -> dict:
        """mp4 in -> finished mp4 out (+ per-stage seconds). `segments`: the film's shots in order,
        [{frames, src_fps, src_frames}] in output-fps frames (from assembly). None -> the input is one
        raw clip at its own fps (no repeats to remove)."""
        import torch

        fc, t = self.fc, {}
        t0 = time.time()
        with tempfile.TemporaryDirectory() as d:
            src = os.path.join(d, "in.mp4")
            with open(src, "wb") as f:
                f.write(base64.b64decode(video_b64))
            info = _ffprobe(src)
            v = next(s for s in info["streams"] if s["codec_type"] == "video")
            has_audio = any(s["codec_type"] == "audio" for s in info["streams"])
            w, h = int(v["width"]), int(v["height"])
            num, den = (int(x) for x in v["r_frame_rate"].split("/"))
            in_fps = num / den
            frames = _decode(src, w, h)
            t["decode"] = time.time() - t0

            # 1) interpolate (at the low resolution: 2.25x fewer pixels than after the upscale)
            t1 = time.time()
            made = 0
            if segments is None:
                segments = [{"frames": round(frames.shape[0] / in_fps * fps), "src_fps": in_fps, "src_frames": frames.shape[0], "raw": True}]
            elif sum(int(s["frames"]) for s in segments) != frames.shape[0]:
                segments = [{"frames": frames.shape[0], "src_fps": fps, "src_frames": frames.shape[0]}]  # mismatch: leave timing alone
            out, pos = [], 0
            for s in segments:
                n_in = frames.shape[0] - pos if s.get("raw") else int(s["frames"])
                seg = frames[pos:pos + n_in]
                pos += n_in
                if interpolate and float(s["src_fps"]) < fps - 0.01:
                    r, m = fc.retime_segment(self.rife, seg.float() / 255, float(s["src_fps"]), s.get("src_frames"), not s.get("raw"), int(s["frames"]), fps)
                    out.append((r * 255 + 0.5).clamp(0, 255).byte())
                    made += m
                elif s.get("raw") and abs(in_fps - fps) > 0.01:
                    plan = fc.retime_plan(seg.shape[0], in_fps, int(s["frames"]), fps)  # no interpolation: nearest frame
                    out.append(seg[[p[0] if p[2] < 0.5 else p[1] for p in plan]])
                else:
                    out.append(seg)
            frames = torch.cat(out)
            torch.cuda.synchronize()
            t["interpolate"] = time.time() - t1

            # 2) upscale
            t2 = time.time()
            tw, th = fc.target_size(w, h, short_edge) if upscale else (w, h)
            if upscale:
                frames = fc.upscale(self.esrgan, frames.float() / 255, (tw, th), batch=2)
            torch.cuda.synchronize()
            t["upscale"] = time.time() - t2

            # 3) grade
            t3 = time.time()
            if grade:
                frames = fc.apply_lut(frames, self.lut, self.dev, batch=4)
            torch.cuda.synchronize()
            t["grade"] = time.time() - t3

            # 4) encode (+ the input's audio, copied)
            t4 = time.time()
            dst = os.path.join(d, "out.mp4")
            cmd = ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{tw}x{th}", "-r", str(fps), "-i", "-"]
            if has_audio:
                cmd += ["-i", src, "-map", "0:v", "-map", "1:a", "-c:a", "copy"]
            cmd += ["-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", "-c:v", "libx264", "-preset", "medium", "-crf", "18",
                    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
                    "-r", str(fps), "-fps_mode", "cfr", "-video_track_timescale", str(fps * 1000), "-movflags", "+faststart", dst]  # no -shortest: it cut the last video frame
            p = subprocess.Popen(cmd, stdin=subprocess.PIPE)
            for i in range(frames.shape[0]):
                p.stdin.write(frames[i].permute(1, 2, 0).contiguous().numpy().tobytes())
            p.stdin.close()
            if p.wait() != 0:
                raise RuntimeError("ffmpeg encode failed")
            t["encode"] = time.time() - t4
            with open(dst, "rb") as f:
                mp4 = f.read()
        cold, self.cold = self.cold, False
        t["total"] = time.time() - t0
        return {"video_b64": base64.b64encode(mp4).decode(), "seconds": {k: round(x, 2) for k, x in t.items()}, "load_seconds": round(self.load_seconds, 2),
                "cold": cold, "enter_at": self.enter_at, "frames_out": int(frames.shape[0]), "interpolated_frames": made, "size": [tw, th], "fps": fps,
                "usd_per_sec": FINISH_USD_PER_SEC, "gpu": "L4", "models": {"upscale": "Real-ESRGAN x2plus", "interpolate": "Practical-RIFE 4.26", "grade": "frameloop LUT v1"}}


@app.function(image=image, timeout=300, cpu=2, memory=4096)
def compare(before_b64: str, after_b64: str, height: int = 1080, stills: list | None = None) -> dict:
    """Side-by-side (same scale, labelled) + still pairs, on Debian's ffmpeg (has drawtext)."""
    t0 = time.time()
    font = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
    lab = lambda s: f"drawtext=fontfile={font}:text='{s}':x=24:y=24:fontsize=h/22:fontcolor=white:box=1:boxcolor=black@0.5:boxborderw=10"  # noqa: E731
    out = {}
    with tempfile.TemporaryDirectory() as d:
        b, a = os.path.join(d, "b.mp4"), os.path.join(d, "a.mp4")
        for p, data in ((b, before_b64), (a, after_b64)):
            with open(p, "wb") as f:
                f.write(base64.b64decode(data))
        sbs = os.path.join(d, "sbs.mp4")
        # before is shown at the after's size (lanczos), both at 24 fps
        fc = (f"[0:v]fps=24,scale=-2:{height}:flags=lanczos,setsar=1,{lab('before')}[l];"
              f"[1:v]fps=24,scale=-2:{height}:flags=lanczos,setsar=1,{lab('after')}[r];[l][r]hstack=inputs=2,format=yuv420p[v]")
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", b, "-i", a, "-filter_complex", fc, "-map", "[v]", "-map", "1:a?", "-c:v", "libx264",
                        "-preset", "fast", "-crf", "20", "-c:a", "copy", "-movflags", "+faststart", sbs], check=True)
        out["side_by_side"] = base64.b64encode(open(sbs, "rb").read()).decode()
        for i, ts in enumerate(stills or []):
            for name, src in (("before", b), ("after", a)):
                png = os.path.join(d, f"{i}_{name}.png")
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", str(ts), "-i", src, "-frames:v", "1", "-vf", f"scale=-2:{height}:flags=lanczos", png], check=True)
                out[f"still_{i + 1}_{name}"] = base64.b64encode(open(png, "rb").read()).decode()
    out["seconds"] = time.time() - t0
    return out


@app.function(image=image, timeout=600)
@modal.asgi_app(requires_proxy_auth=True)
def api():
    """POST /submit -> {call_id}; GET /result/{call_id} -> running | succeeded (+mp4) | failed. Proxy-auth protected."""
    from fastapi import FastAPI
    from pydantic import BaseModel

    web = FastAPI()

    class Job(BaseModel):
        video_b64: str
        segments: list[dict] | None = None
        short_edge: int = 1080
        fps: int = 24

    @web.post("/submit")
    def submit(job: Job):
        call = Finisher().finish.spawn(job.video_b64, job.segments, job.short_edge, job.fps)
        return {"call_id": call.object_id, "submitted_at": time.time()}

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
        out["usd_cold"] = round((out["load_seconds"] + 15) * rate, 5) if out.get("cold") else 0.0  # boot: 9.4 s measured in the bench, rounded up
        out["usd_total"] = round(out["usd_run"] + out["usd_cold"], 5)
        return {"state": "succeeded", **out}

    return web


# ----------------------------------------------------------------------------------------------
# A7 bench with its own hard stop. Spend is kept in out/a7/spend.json across runs (Modal's billing
# report only has whole days). Every container is charged from the moment we ask for it until the
# reply, plus its warm window, at the full container rate: an over-estimate, never an under-one.

LEDGER = "out/a7/spend.json"


class _SkipClips(Exception):
    pass


class Budget:
    def __init__(self, cap: float = BUDGET_USD):
        self.cap = cap
        os.makedirs(os.path.dirname(LEDGER), exist_ok=True)
        self.entries = json.load(open(LEDGER)) if os.path.exists(LEDGER) else []

    @property
    def spent(self) -> float:
        return sum(e["usd"] for e in self.entries)

    def check(self, what: str, worst_seconds: float, rate: float):
        worst = worst_seconds * rate
        print(f"[budget] spent ${self.spent:.4f}; {what}: worst case ${worst:.4f} ({worst_seconds:.0f} s x ${rate:.6f}/s); cap ${self.cap:.2f}", flush=True)
        if self.spent + worst > self.cap:
            raise SystemExit(f"[budget] HARD STOP: {what} could take the A7 total past ${self.cap:.2f}")

    def add(self, what: str, seconds: float, rate: float, **extra):
        self.entries.append({"what": what, "seconds": round(seconds, 2), "usd": round(seconds * rate, 5), "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), **extra})
        json.dump(self.entries, open(LEDGER, "w"), indent=1)
        print(f"[budget] +${seconds * rate:.4f} for {what} ({seconds:.1f} s) -> A7 total ${self.spent:.4f} of ${self.cap:.2f}", flush=True)


@app.local_entrypoint()
def prefetch_weights():
    """modal run modal/frameloop_finish.py::prefetch_weights  (CPU box, charged to the A7 ledger)."""
    budget = Budget()
    budget.check("prefetch", 900 + 10, CPU_BOX_USD_PER_SEC)
    t0 = time.time()
    try:
        r = prefetch.remote()
        print(r["files"])
    finally:
        budget.add("prefetch (cpu=2, 4 GiB)", time.time() - t0, CPU_BOX_USD_PER_SEC)


FIXTURE = "evals/golden/fixtures/mountain-wanderer"
# the film's shots (fixture ledger + ffprobe of clips/): s1 living still 4.0 s at 24 fps (96 frames),
# s2/s3 Wan 2.2 49 frames at 16 fps (3.0625 s -> 74 film frames each)
FIXTURE_SEGMENTS = [{"frames": 96, "src_fps": 24, "src_frames": 96}, {"frames": 74, "src_fps": 16, "src_frames": 49},
                    {"frames": 74, "src_fps": 16, "src_frames": 49}]


@app.local_entrypoint()
def bench(film_runs: int = 2, clip: str = "s2", clips: bool = True):
    """modal run modal/frameloop_finish.py::bench  -> out/a7/: before/after, side-by-side, stills, timings, spend."""
    budget = Budget()
    os.makedirs("out/a7", exist_ok=True)
    film_b64 = base64.b64encode(open(f"{FIXTURE}/film.mp4", "rb").read()).decode()
    open("out/a7/before.mp4", "wb").write(open(f"{FIXTURE}/film.mp4", "rb").read())
    worst = FINISH_TIMEOUT + 60 + SCALEDOWN  # one call can't run longer than its timeout (+ boot + warm window)
    f = Finisher()
    results = []
    window_start = time.time()
    last_end = window_start

    def finish_call(label, b64, segments):
        nonlocal last_end
        # charge the container from the first ask (incl. boot + load) to the end of its warm window
        budget.check(label, worst, FINISH_USD_PER_SEC)
        t0 = time.time()
        try:
            r = f.finish.remote(b64, segments)
        finally:
            end = time.time()
            # since the previous call ended the container was warm (idle) or this is a fresh boot: bill the gap either way
            budget.add(label, end - (t0 if not results else last_end), FINISH_USD_PER_SEC, wall=round(end - t0, 2))
            last_end = end
        r["wall"] = round(end - t0, 2)
        r["queued"] = round(max(0.0, r["enter_at"] - t0), 2) if r["cold"] else 0.0  # waiting for a GPU + boot, before our code ran
        results.append((label, r))
        print(json.dumps({"run": label, "wall": r["wall"], "cold": r["cold"], "load_s": r["load_seconds"], **r["seconds"],
                          "frames_out": r["frames_out"], "interpolated": r["interpolated_frames"], "size": r["size"]}), flush=True)
        return r

    ri = None
    try:
        r = None
        for i in range(film_runs):
            r = finish_call(f"film run {i + 1}", film_b64, FIXTURE_SEGMENTS)
        open("out/a7/after.mp4", "wb").write(base64.b64decode(r["video_b64"]))
        clip_bytes = open(f"{FIXTURE}/clips/{clip}.mp4", "rb").read()
        if not clips:
            raise _SkipClips()
        open(f"out/a7/clip_{clip}_before.mp4", "wb").write(clip_bytes)
        rc = finish_call(f"raw clip {clip}", base64.b64encode(clip_bytes).decode(), None)
        open(f"out/a7/clip_{clip}_after.mp4", "wb").write(base64.b64decode(rc["video_b64"]))
        # interpolation only (no upscale/grade) on the raw clip, to judge motion alone
        ri = None
        budget.check(f"raw clip {clip} interp-only", worst, FINISH_USD_PER_SEC)
        t0 = time.time()
        try:
            ri = f.finish.remote(base64.b64encode(clip_bytes).decode(), None, 1080, 24, False, True, False)
        finally:
            end = time.time()
            budget.add(f"raw clip {clip} interp-only", end - last_end, FINISH_USD_PER_SEC, wall=round(end - t0, 2))
            last_end = end
        open(f"out/a7/clip_{clip}_interp_only.mp4", "wb").write(base64.b64decode(ri["video_b64"]))
    except _SkipClips:
        pass
    finally:
        budget.add("warm window after last call", SCALEDOWN, FINISH_USD_PER_SEC)

    # side-by-side + stills on a small CPU box
    budget.check("compare (cpu)", 300 + 30, CPU_BOX_USD_PER_SEC)
    t0 = time.time()
    try:
        after_b64 = base64.b64encode(open("out/a7/after.mp4", "rb").read()).decode()
        c = compare.remote(film_b64, after_b64, 1080, [1.5, 5.0, 8.5])
        cc = compare.remote(base64.b64encode(clip_bytes).decode(), base64.b64encode(open(f"out/a7/clip_{clip}_after.mp4", "rb").read()).decode(), 1080, []) if clips else None
    finally:
        budget.add("compare (cpu)", time.time() - t0, CPU_BOX_USD_PER_SEC)
    open("out/a7/side_by_side.mp4", "wb").write(base64.b64decode(c["side_by_side"]))
    if cc:
        open(f"out/a7/clip_{clip}_side_by_side.mp4", "wb").write(base64.b64decode(cc["side_by_side"]))
    for k, val in c.items():
        if k.startswith("still_"):
            open(f"out/a7/{k}.png", "wb").write(base64.b64decode(val))

    # timings: $ per 10 s of film from the warm run's stage seconds; the cold start separately
    film_seconds = 244 / 24
    warm = [r for label, r in results if label.startswith("film") and not r["cold"]] or [results[0][1]]
    cold = next((r for _, r in results if r["cold"]), None)
    w = warm[-1]
    per10 = {k: round(v * 10 / film_seconds, 2) for k, v in w["seconds"].items()}
    report = {
        "film_seconds": round(film_seconds, 3),
        "warm_stage_seconds": w["seconds"],
        "warm_seconds_per_10s": per10,
        "warm_usd_per_10s": round(per10["total"] * FINISH_USD_PER_SEC, 4),
        "cold_start": None if not cold else {
            "wall_minus_run_s": round(cold["wall"] - cold["seconds"]["total"], 1), "queued_s": cold["queued"], "load_s": cold["load_seconds"],
            # charged by the ledger (queue included: an over-estimate) vs billed (container up -> our code; ~10 s boot allowance)
            "usd_ledger": round((cold["wall"] - cold["seconds"]["total"]) * FINISH_USD_PER_SEC, 4),
            "usd_billed_est": round((10 + cold["load_seconds"] + max(0.0, cold["wall"] - cold["seconds"]["total"] - cold["queued"] - cold["load_seconds"])) * FINISH_USD_PER_SEC, 4)},
        "warm_window_usd": round(SCALEDOWN * FINISH_USD_PER_SEC, 4),
        "rate_usd_per_sec": FINISH_USD_PER_SEC,
        "runs": [{"label": label, "wall": r["wall"], "cold": r["cold"], "seconds": r["seconds"], "frames_out": r["frames_out"],
                  "interpolated_frames": r["interpolated_frames"], "size": r["size"]} for label, r in results]
        + ([{"label": f"raw clip {clip} interp-only", "seconds": ri["seconds"], "frames_out": ri["frames_out"], "interpolated_frames": ri["interpolated_frames"]}] if ri else []),
        "a7_total_usd": round(budget.spent, 4),
    }
    json.dump(report, open("out/a7/timings.json", "w"), indent=1)
    print(json.dumps(report, indent=1))
