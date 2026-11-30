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
Blur A/B: modal run modal/frameloop_finish.py::blur_ab --clips a.mp4,b.mp4   (motion blur off vs on; $0.10 stop, out/a7/blur/)
"""
import base64
import json
import os
import subprocess
import tempfile
import time
from pathlib import Path

import modal

from guard import GuardStop, Metered, Watchdog, _meter, container_spend, count_running, gpu_kwargs

APP_NAME = "frameloop-finish"
app = modal.App(APP_NAME)
weights = modal.Volume.from_name("frameloop-finish-weights", create_if_missing=True)

# modal.com/pricing, checked 2026-11-21
L4_USD_PER_SEC = 0.000222
CPU_CORE_USD_PER_SEC = 0.0000131
MEM_GIB_USD_PER_SEC = 0.00000222
GPU_CPU, GPU_MEM_GIB = 4, 16
FINISH_USD_PER_SEC = L4_USD_PER_SEC + GPU_CPU * CPU_CORE_USD_PER_SEC + GPU_MEM_GIB * MEM_GIB_USD_PER_SEC  # ~$0.00031
CPU_BOX_USD_PER_SEC = 2 * CPU_CORE_USD_PER_SEC + 4 * MEM_GIB_USD_PER_SEC  # prefetch / compare box
SCALEDOWN = 30
FINISH_TIMEOUT = 360  # a 10 s film takes ~80 s; this caps the worst case of one call at ~$0.14
BUDGET_USD = 1.00  # A7 total, including prefetch, boots and idle

ESRGAN_URL = "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.1/RealESRGAN_x2plus.pth"
GENERAL_URLS = {  # Real-ESRGAN v0.2.5.0 release assets (same BSD-3-Clause repo)
    "realesr-general-x4v3.pth": "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth",
    "realesr-general-wdn-x4v3.pth": "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-wdn-x4v3.pth",
}
RIFE_GDRIVE_ID = "1gViYvvQrtETBgU1w8axZSsr7YUuw31uy"  # Practical-RIFE README: "4.26 - 2024.09.21 | Google Drive"
RIFE_REPO_COMMIT = "bbfd2ea90910789a860ea3e2b32a240cd577b75e"  # Practical-RIFE main, 2026-11-21

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "git", "unzip", "fonts-dejavu-core")
    .pip_install("torch==2.6.0", "numpy<2.3", "gdown==5.2.0", "fastapi[standard]")
    # Practical-RIFE code (MIT): the release zip's IFNet imports model.warplayer from the repo
    .run_commands(f"git clone https://github.com/hzwer/Practical-RIFE /opt/rife && cd /opt/rife && git checkout {RIFE_REPO_COMMIT}")
    .add_local_file(Path(__file__).parent / "finish_core.py", "/root/finish_core.py")
    .add_local_python_source("guard")  # the budget guard (modal/guard.py), in every container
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
    for name, url in GENERAL_URLS.items():
        if not os.path.exists(f"/weights/esrgan/{name}"):
            urllib.request.urlretrieve(url, f"/weights/esrgan/{name}.part")
            os.replace(f"/weights/esrgan/{name}.part", f"/weights/esrgan/{name}")
            weights.commit()
            print(f"downloaded {url}", flush=True)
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


def _ffmpeg_resize(frames, cw: int, ch: int, tw: int, th: int, unsharp: float = 0.0):
    """(N,3,h,w) uint8 -> (N,3,th,tw) uint8: lanczos to the cover size, centre crop, optional mild unsharp."""
    import numpy as np
    import torch

    n, _, h, w = frames.shape
    vf = f"scale={cw}:{ch}:flags=lanczos,crop={tw}:{th}"
    if unsharp > 0:
        vf += f",unsharp=5:5:{unsharp}:5:5:0"  # luma only
    raw = frames.permute(0, 2, 3, 1).contiguous().numpy().tobytes()
    out = subprocess.run(["ffmpeg", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-i", "-", "-vf", vf,
                          "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], input=raw, capture_output=True, check=True).stdout
    return torch.from_numpy(np.frombuffer(out, dtype=np.uint8).reshape(n, th, tw, 3).copy()).permute(0, 3, 1, 2)


@app.cls(image=image, volumes={"/weights": weights}, cpu=GPU_CPU, memory=GPU_MEM_GIB * 1024,
         **gpu_kwargs(gpu="L4", timeout=FINISH_TIMEOUT, test=False, max_containers=1, scaledown=SCALEDOWN, startup_timeout=300))
class Finisher(Metered):
    """On the budget guard (modal/guard.py, CLAUDE.md): metered from container start, retries=0, startup and
    execution timeouts, 2 failed starts disable it. selftest=True: a separate pool whose load always fails,
    metered under its own name, so the guard self-test never disables the real app."""

    usd_per_sec = FINISH_USD_PER_SEC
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
        self.general = {}  # denoise strength -> realesr-general-x4v3 net (weights blended at load)
        self.lut = fc.build_lut(33)
        torch.backends.cudnn.benchmark = True
        self.load_seconds = time.time() - t0
        self.cold = True

    @modal.method()
    def finish(self, video_b64: str, segments: list | None = None, short_edge: int = 1080, fps: int = 24,
               upscale: bool = True, interpolate: bool = True, grade: bool = True,
               upscaler: str = "x2plus", denoise: float = 0.2, grain: float = 0.0, seed: int = 7, unsharp: float = 0.0,
               motion_blur: bool = False, grade_v3: bool = False) -> dict:
        """mp4 in -> finished mp4 out (+ per-stage seconds). `segments`: the film's shots in order,
        [{frames, src_fps, src_frames}] in output-fps frames (from assembly). None -> the input is one
        raw clip at its own fps (no repeats to remove). upscaler: x2plus (Real-ESRGAN x2plus; 720p
        sources take the 1.5x path) | general (realesr-general-x4v3 blended with the weak-denoise
        model at `denoise`) | resize (bicubic only) | lanczos (ffmpeg lanczos, `unsharp` > 0 adds a mild
        luma unsharp). grain: fine luma grain strength (0 = off). upscale=False keeps the film's own size.
        motion_blur (FINISH_MOTION_BLUR): every segment, whatever its own fps or speed change, is retimed by RIFE
        to 2 x fps (Wan 16 -> 48, a clean 3x) and blended in pairs down to fps (a 180-degree shutter); segments
        may carry `speed` (the editor's speed change) so slow motion uses real in-betweens, not repeats."""
        import torch

        self.ready()  # refuses at once when the load failed or the app is disabled
        fc, t = self.fc, {}
        t0 = time.time()
        with tempfile.TemporaryDirectory() as d:
            src = os.path.join(d, "in.mp4")
            with open(src, "wb") as f:
                f.write(base64.b64decode(video_b64))
            info = _ffprobe(src)
            film_segments = segments  # the worker's segments, with each shot's place look (grade v3)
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
                eff, dedupe = fc.segment_timing(float(s["src_fps"]), float(s.get("speed") or 1.0), fps, raw=bool(s.get("raw")))
                if interpolate and (motion_blur or eff < fps - 0.01):
                    r, m = fc.retime_segment(self.rife, seg.float() / 255, eff, s.get("src_frames"), dedupe, int(s["frames"]), fps,
                                             motion_blur=motion_blur, offset=int(s.get("offset") or 0))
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
            path = "none"
            if upscale:
                if upscaler == "lanczos":
                    cw, ch = fc.cover_size(w, h, tw, th)
                    frames = _ffmpeg_resize(frames, cw, ch, tw, th, unsharp)
                    path = "lanczos" + (f"+unsharp{unsharp}" if unsharp > 0 else "")
                elif upscaler == "general":
                    key = round(float(denoise), 3)
                    if key not in self.general:
                        self.general[key] = fc.load_general("/weights/esrgan/realesr-general-x4v3.pth", "/weights/esrgan/realesr-general-wdn-x4v3.pth",
                                                            key, self.dev, half=True)
                    net = self.general[key]
                else:
                    net = self.esrgan if upscaler == "x2plus" else None
                if upscaler != "lanczos":
                    path = fc.upscale_plan(w, h, tw, th, upscaler)["path"]
                    frames = fc.upscale(net, frames.float() / 255, (tw, th), mode=upscaler, batch=1 if upscaler == "general" else 2, device=self.dev)
            torch.cuda.synchronize()
            t["upscale"] = time.time() - t2

            # 3) grade
            t3 = time.time()
            if grade and grade_v3:
                # GRADE_V3: per-place look, black point kept, no global teal; the looks follow the worker's segments
                looks_in = film_segments if film_segments is not None and sum(int(x["frames"]) for x in film_segments) == frames.shape[0] else None
                self.luts_v3 = getattr(self, "luts_v3", {})
                frames = fc.apply_grade_v3(frames, looks_in, self.dev, self.luts_v3, batch=4)
            elif grade:
                frames = fc.apply_lut(frames, self.lut, self.dev, batch=4)
            torch.cuda.synchronize()
            t["grade"] = time.time() - t3

            # 3b) fine grain (after the grade, so the grade doesn't reshape it)
            t3b = time.time()
            if grain > 0:
                frames = fc.add_grain(frames, grain, self.dev, seed=seed)
            torch.cuda.synchronize()
            t["grain"] = time.time() - t3b

            # 4) encode (+ the input's audio, copied)
            t4 = time.time()
            dst = os.path.join(d, "out.mp4")
            cmd = ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{tw}x{th}", "-r", str(fps), "-i", "-"]
            if has_audio:
                cmd += ["-i", src, "-map", "0:v", "-map", "1:a", "-c:a", "copy"]
            cmd += ["-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", "-c:v", "libx264", "-preset", "medium", "-crf", "18",
                    *(["-tune", "grain"] if grain > 0 else []),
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
                "cold": cold, "enter_at": self.enter_at, "frames_out": int(frames.shape[0]), "interpolated_frames": made, "motion_blur": motion_blur, "size": [tw, th], "fps": fps, "upscale_path": path, "grain": grain,
                "usd_per_sec": FINISH_USD_PER_SEC, "gpu": "L4", "models": {"upscale": path if upscaler == "lanczos" else {"x2plus": "Real-ESRGAN x2plus", "general": f"realesr-general-x4v3 (denoise {denoise})", "resize": "bicubic"}[upscaler], "interpolate": "Practical-RIFE 4.26", "grade": "frameloop LUT v3 (per place)" if grade_v3 else "frameloop LUT v1"}}


@app.function(image=image, timeout=300, cpu=2, memory=4096)
def compare(videos_b64: list, labels: list, height: int = 1080, stills: list | None = None, crop: list | None = None, video: bool = True) -> dict:
    """Videos side by side (same height, labelled with drawtext), and for each still time: one PNG per
    video, a labelled row of them, and (with `crop` = [x, y, w, h] fractions) a 100% crop row."""
    t0 = time.time()
    font = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
    lab = lambda s: f"drawtext=fontfile={font}:text='{s}':x=24:y=24:fontsize=h/22:fontcolor=white:box=1:boxcolor=black@0.5:boxborderw=10"  # noqa: E731
    out, n = {}, len(videos_b64)
    with tempfile.TemporaryDirectory() as d:
        paths = []
        for i, data in enumerate(videos_b64):
            paths.append(os.path.join(d, f"v{i}.mp4"))
            with open(paths[-1], "wb") as f:
                f.write(base64.b64decode(data))
        sbs = os.path.join(d, "sbs.mp4")
        if not video:
            sbs = None
        # every input at the same height (lanczos), 24 fps; audio from the last input
        fc = ";".join(f"[{i}:v]fps=24,scale=-2:{height}:flags=lanczos,setsar=1,{lab(labels[i])}[s{i}]" for i in range(n))
        fc += ";" + "".join(f"[s{i}]" for i in range(n)) + f"hstack=inputs={n},format=yuv420p[v]"
        if sbs:
            cmd = ["ffmpeg", "-v", "error", "-y"] + sum((["-i", p] for p in paths), [])
            subprocess.run(cmd + ["-filter_complex", fc, "-map", "[v]", "-map", f"{n - 1}:a?", "-c:v", "libx264", "-preset", "fast", "-crf", "18",
                                  "-c:a", "copy", "-movflags", "+faststart", sbs], check=True)
            out["side_by_side"] = base64.b64encode(open(sbs, "rb").read()).decode()
        for k, ts in enumerate(stills or []):
            pngs = []
            for i, src in enumerate(paths):
                png = os.path.join(d, f"{k}_{i}.png")
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", str(ts), "-i", src, "-frames:v", "1", "-vf", f"scale=-2:{height}:flags=lanczos", png], check=True)
                out[f"still_{k + 1}_{labels[i]}"] = base64.b64encode(open(png, "rb").read()).decode()
                pngs.append(png)
            if n > 2 or crop:
                row = os.path.join(d, f"{k}_row.png")
                ins = sum((["-i", p] for p in pngs), [])
                f_row = ";".join(f"[{i}:v]{lab(labels[i])}[r{i}]" for i in range(n)) + ";" + "".join(f"[r{i}]" for i in range(n)) + f"hstack=inputs={n}"
                subprocess.run(["ffmpeg", "-v", "error", "-y", *ins, "-filter_complex", f_row, row], check=True)
                out[f"still_{k + 1}_row"] = base64.b64encode(open(row, "rb").read()).decode()
                if crop:
                    cx, cy, cw, ch = crop
                    c = f"crop=iw*{cw}:ih*{ch}:iw*{cx}:ih*{cy}"
                    f_crop = ";".join(f"[{i}:v]{c},{lab(labels[i])}[c{i}]" for i in range(n)) + ";" + "".join(f"[c{i}]" for i in range(n)) + f"hstack=inputs={n}"
                    cpng = os.path.join(d, f"{k}_crop.png")
                    subprocess.run(["ffmpeg", "-v", "error", "-y", *ins, "-filter_complex", f_crop, cpng], check=True)
                    out[f"still_{k + 1}_crop100"] = base64.b64encode(open(cpng, "rb").read()).decode()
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
        # user's look review: smoothing + grade ship first; upscaling is a separate switch, off by default
        # (faces went waxy with x2plus), the worker sends upscale=true only with FINISH_RESIZE_1080=1
        upscale: bool = False
        upscaler: str = "lanczos"  # face review: x2plus / general-x4v3 made faces waxy; lanczos keeps them natural
        denoise: float = 0.2
        grain: float = 0.0
        unsharp: float = 0.0
        motion_blur: bool = False  # FINISH_MOTION_BLUR on the worker; off until the owner approves the look
        grade_v3: bool = False  # GRADE_V3 on the worker: per-place look grade; off until the owner approves

    @web.post("/submit")
    def submit(job: Job):
        call = Finisher().finish.spawn(job.video_b64, job.segments, job.short_edge, job.fps, upscale=job.upscale,
                                       upscaler=job.upscaler, denoise=job.denoise, grain=job.grain, unsharp=job.unsharp,
                                       motion_blur=job.motion_blur, grade_v3=job.grade_v3)
        return {"call_id": call.object_id, "submitted_at": time.time()}

    @web.get("/usage")
    def usage(since: float = 0.0):
        """Budget guard: worst-case $ of this app's containers started since `since` (unix s), from container
        start (meter + heartbeats), so callers can stop on real GPU time."""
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
    """`phase` keeps separate caps in one ledger: "a7" (the first $1; old entries have no phase) and "ab"."""

    def __init__(self, cap: float = BUDGET_USD, phase: str = "a7"):
        self.cap, self.phase = cap, phase
        os.makedirs(os.path.dirname(LEDGER), exist_ok=True)
        self.entries = json.load(open(LEDGER)) if os.path.exists(LEDGER) else []

    @property
    def spent(self) -> float:
        return sum(e["usd"] for e in self.entries if e.get("phase", "a7") == self.phase)

    def check(self, what: str, worst_seconds: float, rate: float):
        worst = worst_seconds * rate
        print(f"[budget:{self.phase}] spent ${self.spent:.4f}; {what}: worst case ${worst:.4f} ({worst_seconds:.0f} s x ${rate:.6f}/s); cap ${self.cap:.2f}", flush=True)
        if self.spent + worst > self.cap:
            raise SystemExit(f"[budget:{self.phase}] HARD STOP: {what} could take the {self.phase} total past ${self.cap:.2f}")

    def add(self, what: str, seconds: float, rate: float, **extra):
        self.entries.append({"what": what, "seconds": round(seconds, 2), "usd": round(seconds * rate, 5), "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "phase": self.phase, **extra})
        json.dump(self.entries, open(LEDGER, "w"), indent=1)
        print(f"[budget:{self.phase}] +${seconds * rate:.4f} for {what} ({seconds:.1f} s) -> {self.phase} total ${self.spent:.4f} of ${self.cap:.2f}", flush=True)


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
        c = compare.remote([film_b64, after_b64], ["before", "after"], 1080, [1.5, 5.0, 8.5])
        cc = compare.remote([base64.b64encode(clip_bytes).decode(), base64.b64encode(open(f"out/a7/clip_{clip}_after.mp4", "rb").read()).decode()],
                            ["before", "after"], 1080, []) if clips else None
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


# ----------------------------------------------------------------------------------------------
# A/B (the user's look review): A = Real-ESRGAN x2plus, B = realesr-general-x4v3 with a low denoise
# strength; both with the same grade and the same seeded fine grain. Plus the 720p paths on clip s2.
# Own hard stop: $0.30 for this A/B ("ab" phase of the ledger), separate from the first $1.

AB_CAP = 0.30
AB_GRAIN = 0.015  # ~3.8/255 std at mid-grey, fading to 0 at black and white
AB_DENOISE = 0.2  # Real-ESRGAN's denoise_strength: 0 = keep noise/texture, 1 = full denoise
AB_STILLS = [1.5, 5.0, 8.5]  # one per shot
AB_CROP = [0.35, 0.05, 0.30, 0.50]  # 100% crop around the subject (x, y, w, h as fractions)


@app.local_entrypoint()
def prefetch_ab():
    """modal run modal/frameloop_finish.py::prefetch_ab  (adds the general-x4v3 weights; ab ledger)."""
    budget = Budget(AB_CAP, "ab")
    budget.check("prefetch (general x4v3)", 900 + 10, CPU_BOX_USD_PER_SEC)
    t0 = time.time()
    try:
        print(prefetch.remote()["files"])
    finally:
        budget.add("prefetch general x4v3 (cpu=2, 4 GiB)", time.time() - t0, CPU_BOX_USD_PER_SEC)


@app.local_entrypoint()
def bench_ab(denoise: float = AB_DENOISE, grain: float = AB_GRAIN, clip: str = "s2"):
    """modal run modal/frameloop_finish.py::bench_ab  -> out/a7/ab/"""
    budget = Budget(AB_CAP, "ab")
    os.makedirs("out/a7/ab", exist_ok=True)
    enc = lambda path: base64.b64encode(open(path, "rb").read()).decode()  # noqa: E731
    film_b64, clip_b64 = enc(f"{FIXTURE}/film.mp4"), enc(f"{FIXTURE}/clips/{clip}.mp4")
    worst = FINISH_TIMEOUT + 60 + SCALEDOWN
    f = Finisher()
    runs, last_end = {}, None

    def call(label, b64, segments, **kw):
        nonlocal last_end
        budget.check(label, worst, FINISH_USD_PER_SEC)
        t0 = time.time()
        try:
            r = f.finish.remote(b64, segments, 1080, 24, True, True, True, **kw)
        finally:
            end = time.time()
            budget.add(label, end - (last_end or t0), FINISH_USD_PER_SEC, wall=round(end - t0, 2))
            last_end = end
        r["wall"] = round(end - t0, 2)
        r["queued"] = round(max(0.0, r["enter_at"] - t0), 2) if r["cold"] else 0.0
        open(f"out/a7/ab/{label}.mp4", "wb").write(base64.b64decode(r.pop("video_b64")))
        runs[label] = r
        print(json.dumps({"run": label, "wall": r["wall"], "cold": r["cold"], "path": r["upscale_path"], **r["seconds"], "size": r["size"]}), flush=True)

    try:
        call("A_x2plus", film_b64, FIXTURE_SEGMENTS, upscaler="x2plus", grain=grain)
        call("B_general", film_b64, FIXTURE_SEGMENTS, upscaler="general", denoise=denoise, grain=grain)
        # 720p source (raw Wan clip): the 1.5x path vs a plain resize vs the general model
        call(f"{clip}_x2plus_1.5x", clip_b64, None, upscaler="x2plus", grain=grain)
        call(f"{clip}_resize", clip_b64, None, upscaler="resize", grain=grain)
        call(f"{clip}_general", clip_b64, None, upscaler="general", denoise=denoise, grain=grain)
    finally:
        if last_end:
            budget.add("ab warm window after last call", SCALEDOWN, FINISH_USD_PER_SEC)

    budget.check("ab compare (cpu)", 3 * 300 + 30, CPU_BOX_USD_PER_SEC)
    t0 = time.time()
    try:
        a, b = enc("out/a7/ab/A_x2plus.mp4"), enc("out/a7/ab/B_general.mp4")
        sbs = compare.remote([a, b], ["A x2plus", "B general"], 1080, [])
        tri = compare.remote([film_b64, a, b], ["original", "A x2plus", "B general"], 1080, AB_STILLS, AB_CROP, False)
        cl = compare.remote([clip_b64] + [enc(f"out/a7/ab/{clip}_{k}.mp4") for k in ("x2plus_1.5x", "resize", "general")],
                            ["original 720p", "x2plus 1.5x", "resize", "general"], 1080, [1.5], [0.30, 0.0, 0.30, 0.6])
    finally:
        budget.add("ab compare (cpu)", time.time() - t0, CPU_BOX_USD_PER_SEC)
    open("out/a7/ab/side_by_side_ab.mp4", "wb").write(base64.b64decode(sbs["side_by_side"]))
    open(f"out/a7/ab/{clip}_side_by_side.mp4", "wb").write(base64.b64decode(cl["side_by_side"]))
    for prefix, res in (("film", tri), (clip, cl)):
        for k, v in res.items():
            if k.startswith("still_"):
                open(f"out/a7/ab/{prefix}_{k.replace(' ', '_')}.png", "wb").write(base64.b64decode(v))

    per10 = lambda r, secs: {k: round(v * 10 / secs, 2) for k, v in r["seconds"].items()}  # noqa: E731
    film_s, clip_s = 244 / 24, 74 / 24
    report = {"denoise": denoise, "grain": grain, "rate_usd_per_sec": FINISH_USD_PER_SEC, "arms": {}, "clip_720p": {}}
    for label, r in runs.items():
        secs = film_s if label in ("A_x2plus", "B_general") else clip_s
        row = {"path": r["upscale_path"], "size": r["size"], "cold": r["cold"], "wall": r["wall"], "queued": r["queued"], "seconds": r["seconds"],
               "seconds_per_10s": per10(r, secs), "usd_per_10s_warm": round(r["seconds"]["total"] * 10 / secs * FINISH_USD_PER_SEC, 4)}
        if r["cold"]:
            row["cold_start_usd"] = round(max(0.0, r["wall"] - r["seconds"]["total"]) * FINISH_USD_PER_SEC, 4)
        (report["arms"] if secs == film_s else report["clip_720p"])[label] = row
    report["ab_total_usd"] = round(budget.spent, 4)
    json.dump(report, open("out/a7/ab/timings.json", "w"), indent=1)
    print(json.dumps(report, indent=1))


# ----------------------------------------------------------------------------------------------
# Face round (the user's look review): same arms on the film and on raw clip s2, all with the v2 grade
# (lifted shadows) and 24 fps smoothing. Panels (2x nearest face crops) are built locally from these
# files by scripts in docs/A7_FINISHING.md, so only the GPU calls cost anything. Same "ab" ledger and
# $0.30 cap as the A/B. Calls are capped at FACES_TIMEOUT so one call's worst case stays small, and a
# cold call is charged from its container start (minus a 10 s boot allowance), not from the request:
# Modal doesn't bill the GPU queue.

FACES_TIMEOUT = 200
FACE_ARMS = {
    "0_lanczos": dict(upscale=True, upscaler="lanczos", grain=0.0),
    "A_x2plus": dict(upscale=True, upscaler="x2plus", grain=AB_GRAIN),
    "B_general": dict(upscale=True, upscaler="general", denoise=AB_DENOISE, grain=AB_GRAIN),
    "C_lanczos_sharp": dict(upscale=True, upscaler="lanczos", unsharp=0.35, grain=AB_GRAIN),
}


@app.local_entrypoint()
def bench_faces(clip: str = "s2", native: bool = True):
    """modal run modal/frameloop_finish.py::bench_faces  -> out/a7/faces/<source>_<arm>.mp4 + timings.json"""
    budget = Budget(AB_CAP, "ab")
    os.makedirs("out/a7/faces", exist_ok=True)
    enc = lambda path: base64.b64encode(open(path, "rb").read()).decode()  # noqa: E731
    sources = {"film": (enc(f"{FIXTURE}/film.mp4"), FIXTURE_SEGMENTS, 244 / 24), clip: (enc(f"{FIXTURE}/clips/{clip}.mp4"), None, 74 / 24)}
    f = Finisher.with_options(timeout=FACES_TIMEOUT)()
    worst = FACES_TIMEOUT + 10 + SCALEDOWN
    runs, last_end = {}, None

    def call(label, b64, segments, **kw):
        nonlocal last_end
        if os.path.exists(f"out/a7/faces/{label}.mp4") and os.path.exists(f"out/a7/faces/{label}.json"):
            runs[label] = json.load(open(f"out/a7/faces/{label}.json"))  # done in an earlier (interrupted) run: don't pay twice
            return
        budget.check(label, worst, FINISH_USD_PER_SEC)
        t0 = time.time()
        r = None
        try:
            r = f.finish.remote(b64, segments, 1080, 24, kw.pop("upscale"), True, True, **kw)
        finally:
            end = time.time()
            if last_end is not None:
                start = last_end  # warm: the idle gap since the previous reply is billed too
            elif r is not None:
                start = max(t0, r["enter_at"] - 10)  # cold: from container start (10 s boot allowance)
            else:
                start = t0  # failed before we know: charge everything
            budget.add(label, end - start, FINISH_USD_PER_SEC, wall=round(end - t0, 2))
            last_end = end
        r["wall"] = round(end - t0, 2)
        open(f"out/a7/faces/{label}.mp4", "wb").write(base64.b64decode(r.pop("video_b64")))
        json.dump(r, open(f"out/a7/faces/{label}.json", "w"))
        runs[label] = r
        print(json.dumps({"run": label, "wall": r["wall"], "cold": r["cold"], "path": r["upscale_path"], **r["seconds"], "size": r["size"]}), flush=True)

    try:
        for src, (b64, segs, _) in sources.items():
            if native:
                call(f"{src}_native", b64, segs, upscale=False, grain=0.0)  # smoothing + grade only, film's own size
            for arm, kw in FACE_ARMS.items():
                call(f"{src}_{arm}", b64, segs, **dict(kw))
    finally:
        if last_end:
            budget.add("faces warm window after last call", SCALEDOWN, FINISH_USD_PER_SEC)

    report = {"rate_usd_per_sec": FINISH_USD_PER_SEC, "grain": AB_GRAIN, "denoise": AB_DENOISE, "runs": {}}
    for label, r in runs.items():
        secs = next(s for src, (_, _, s) in sources.items() if label.startswith(src + "_"))
        report["runs"][label] = {"path": r["upscale_path"], "size": r["size"], "cold": r["cold"], "wall": r["wall"], "seconds": r["seconds"],
                                 "seconds_per_10s": {k: round(v * 10 / secs, 2) for k, v in r["seconds"].items()},
                                 "usd_per_10s_warm": round(r["seconds"]["total"] * 10 / secs * FINISH_USD_PER_SEC, 4)}
    report["ab_total_usd"] = round(budget.spent, 4)
    json.dump(report, open("out/a7/faces/timings.json", "w"), indent=1)
    print(json.dumps(report, indent=1))


# ----------------------------------------------------------------------------------------------
# Motion blur A/B (FINISH_MOTION_BLUR): each given raw clip finished twice, blur off and on (smoothing + grade,
# the film's own size, no upscale), so before/after side-by-sides can be built. Own hard stop: $0.10.

BLUR_CAP = 0.10
BLUR_TIMEOUT = 180  # a 5 s 832x480 clip at 48 fps intermediate: ~160 RIFE frames, far under this (NOT MEASURED)


@app.local_entrypoint()
def blur_ab(clips: str, out_dir: str = "out/a7/blur"):
    """modal run modal/frameloop_finish.py::blur_ab --clips a.mp4,b.mp4
    -> <out_dir>/<name>_blur_off.mp4, <name>_blur_on.mp4, <name>_*.json, timings.json; spend -> out/a7/spend.json
    ("blur" phase) and one line per call in out/spend/ledger.jsonl."""
    budget = Budget(BLUR_CAP, "blur")
    os.makedirs(out_dir, exist_ok=True)
    f = Finisher.with_options(timeout=BLUR_TIMEOUT)()
    worst = BLUR_TIMEOUT + 60 + SCALEDOWN
    runs, last_end = {}, None

    def ledger(item, usd, wall):
        os.makedirs("out/spend", exist_ok=True)
        with open("out/spend/ledger.jsonl", "a") as lf:
            lf.write(json.dumps({"time": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "app": APP_NAME, "item": item,
                                 "guardUsd": None, "jobUsd": round(usd, 5), "wallSec": round(wall, 2),
                                 "source": "blur_ab local estimate (container start -> reply); check the guard meter /usage"}) + "\n")

    try:
        for path in [c for c in clips.split(",") if c]:
            name = Path(path).stem
            b64 = base64.b64encode(open(path, "rb").read()).decode()
            for blur in (False, True):
                label = f"{name}_blur_{'on' if blur else 'off'}"
                budget.check(label, worst, FINISH_USD_PER_SEC)
                t0, r = time.time(), None
                try:
                    r = f.finish.remote(b64, None, 1080, 24, upscale=False, interpolate=True, grade=True, motion_blur=blur)
                finally:
                    end = time.time()
                    start = last_end if last_end is not None else (max(t0, r["enter_at"] - 10) if r is not None else t0)
                    budget.add(label, end - start, FINISH_USD_PER_SEC, wall=round(end - t0, 2))
                    ledger(label, (end - start) * FINISH_USD_PER_SEC, end - t0)
                    last_end = end
                r["wall"] = round(end - t0, 2)
                open(f"{out_dir}/{label}.mp4", "wb").write(base64.b64decode(r.pop("video_b64")))
                json.dump(r, open(f"{out_dir}/{label}.json", "w"))
                runs[label] = {k: r[k] for k in ("wall", "cold", "seconds", "frames_out", "interpolated_frames", "motion_blur", "size")}
                print(json.dumps({"run": label, **runs[label]}), flush=True)
    finally:
        if last_end:
            budget.add("blur warm window after last call", SCALEDOWN, FINISH_USD_PER_SEC)
            ledger("blur warm window after last call", SCALEDOWN * FINISH_USD_PER_SEC, 0)
    report = {"rate_usd_per_sec": FINISH_USD_PER_SEC, "runs": runs, "blur_total_usd": round(budget.spent, 4)}
    json.dump(report, open(f"{out_dir}/timings.json", "w"), indent=1)
    print(json.dumps(report, indent=1))


@app.local_entrypoint()
def guard_selftest():
    """modal run modal/frameloop_finish.py::guard_selftest  (~$0.03: an ephemeral copy of this app, one L4 start)
    1. a real Finisher start + a 1 s synthetic clip finished: metered from container start, state ready
    2. the selftest pool (load always fails): calls refused, the caller stops the app after 2 failed calls;
       the real app's failure counter is untouched
    Prints GUARD SELF-TEST PASSED / FAILED."""
    import json as _json

    d = _meter()
    for k in (f"disabled:{APP_NAME}-selftest", f"fails:{APP_NAME}-selftest"):
        d.pop(k, None)
    os.environ.setdefault("MODAL_CLI", os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".venv-modal", "bin", "modal"))
    t0 = time.time()
    checks = {}
    with tempfile.TemporaryDirectory() as tmp:
        clip = os.path.join(tmp, "c.mp4")  # 1 s, 16 fps, 320x180 test pattern, no audio
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=16:duration=1", "-pix_fmt", "yuv420p", clip], check=True)
        b64 = base64.b64encode(open(clip, "rb").read()).decode()
    out = Finisher().finish.remote(b64, None, 180, 24, upscale=False)
    _, rows = container_spend([APP_NAME], since=t0 - 5)
    checks["real start metered from container start"] = any(r.get("state") in ("ready", "stopped") for r in rows) and bool(out.get("video_b64"))
    real_fails_before = int(d.get(f"fails:{APP_NAME}", 0))
    wd = Watchdog([f"{APP_NAME}-selftest"], cap_usd=0.10, prior_usd=0.0, usd_per_sec=FINISH_USD_PER_SEC, scaledown=SCALEDOWN, app_id=app.app_id, on_halt="raise")
    refused = 0
    try:
        for i in range(3):
            try:
                wd.call(Finisher(selftest=True).finish.remote, (b64, None, 180, 24), 0.001, f"selftest call {i + 1}")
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
    print("GUARD SELF-TEST PASSED" if all(checks.values()) else "GUARD SELF-TEST FAILED")
