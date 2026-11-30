"""
A7 finishing core: the pure processing used by modal/frameloop_finish.py (and runnable locally on
CPU for checks). No Modal import here.

  upscale      Real-ESRGAN x2plus (RRDBNet) or realesr-general-x4v3 with a denoise blend
               (SRVGGNetCompact), BSD-3-Clause code and weights, then an antialiased bicubic resize
               that covers the exact standard size (1920x1080 / 1080x1920 / 1080x1080) and a minimal
               centre crop; 720p sources take a 1.5x path
  grain        optional fine luma grain, seeded (off unless asked)
  interpolate  Practical-RIFE 4.26 (MIT, weights under the same MIT licence per its README),
               per segment, never across a cut: 16 fps Wan clips -> 24 fps; with motion blur every
               source (any fps, any speed change) -> 48 fps, then pairs blended to 24 fps (180-degree shutter)
  grade        one 3D LUT we generate here (gentle S-curve, highlight roll-off, slightly lower
               saturation with skin hues protected, a very small cool-shadow / warm-highlight split)
  grade v3     (GRADE_V3=1 on the worker, off until approved) contrast-preserving, black point kept, no global
               teal/cool split; one LUT per place look (golden / blue_dusk / overcast / neon_night / neutral),
               applied per segment (each shot gets its own place's look)

Frames are float tensors in [0, 1], shape (3, H, W), RGB.
"""
import math

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

# ----------------------------------------------------------------------------------------------
# Real-ESRGAN generator (RRDBNet, the architecture of basicsr/archs/rrdbnet_arch.py, Apache-2.0;
# rewritten here so the image doesn't need basicsr). Keys match RealESRGAN_x2plus.pth.


class _RDB(nn.Module):
    def __init__(self, f=64, g=32):
        super().__init__()
        self.conv1 = nn.Conv2d(f, g, 3, 1, 1)
        self.conv2 = nn.Conv2d(f + g, g, 3, 1, 1)
        self.conv3 = nn.Conv2d(f + 2 * g, g, 3, 1, 1)
        self.conv4 = nn.Conv2d(f + 3 * g, g, 3, 1, 1)
        self.conv5 = nn.Conv2d(f + 4 * g, f, 3, 1, 1)
        self.lrelu = nn.LeakyReLU(0.2, inplace=True)

    def forward(self, x):
        x1 = self.lrelu(self.conv1(x))
        x2 = self.lrelu(self.conv2(torch.cat((x, x1), 1)))
        x3 = self.lrelu(self.conv3(torch.cat((x, x1, x2), 1)))
        x4 = self.lrelu(self.conv4(torch.cat((x, x1, x2, x3), 1)))
        x5 = self.conv5(torch.cat((x, x1, x2, x3, x4), 1))
        return x5 * 0.2 + x


class _RRDB(nn.Module):
    def __init__(self, f=64, g=32):
        super().__init__()
        self.rdb1, self.rdb2, self.rdb3 = _RDB(f, g), _RDB(f, g), _RDB(f, g)

    def forward(self, x):
        return self.rdb3(self.rdb2(self.rdb1(x))) * 0.2 + x


class RRDBNet(nn.Module):
    """scale=2: pixel-unshuffle by 2 first (12 input channels), then the x4 body -> x2 overall."""

    def __init__(self, scale=2, f=64, blocks=23, g=32):
        super().__init__()
        self.scale = scale
        in_ch = 3 * (4 if scale == 2 else 16 if scale == 1 else 1)
        self.conv_first = nn.Conv2d(in_ch, f, 3, 1, 1)
        self.body = nn.Sequential(*[_RRDB(f, g) for _ in range(blocks)])
        self.conv_body = nn.Conv2d(f, f, 3, 1, 1)
        self.conv_up1 = nn.Conv2d(f, f, 3, 1, 1)
        self.conv_up2 = nn.Conv2d(f, f, 3, 1, 1)
        self.conv_hr = nn.Conv2d(f, f, 3, 1, 1)
        self.conv_last = nn.Conv2d(f, 3, 3, 1, 1)
        self.lrelu = nn.LeakyReLU(0.2, inplace=True)

    def forward(self, x):
        if self.scale == 2:
            x = F.pixel_unshuffle(x, 2)
        elif self.scale == 1:
            x = F.pixel_unshuffle(x, 4)
        feat = self.conv_first(x)
        feat = feat + self.conv_body(self.body(feat))
        feat = self.lrelu(self.conv_up1(F.interpolate(feat, scale_factor=2, mode="nearest")))
        feat = self.lrelu(self.conv_up2(F.interpolate(feat, scale_factor=2, mode="nearest")))
        return self.conv_last(self.lrelu(self.conv_hr(feat)))


def load_esrgan(path: str, device, half: bool) -> RRDBNet:
    net = RRDBNet(scale=2)
    sd = torch.load(path, map_location="cpu", weights_only=True)
    net.load_state_dict(sd.get("params_ema", sd.get("params", sd)), strict=True)
    net = net.eval().to(device)
    return net.half() if half else net


class SRVGGNetCompact(nn.Module):
    """Real-ESRGAN's compact x4 network (realesrgan/archs/srvgg_arch.py, BSD-3-Clause), as used by
    realesr-general-x4v3: convs at the input resolution, one pixel-shuffle, plus a nearest base."""

    def __init__(self, num_feat=64, num_conv=32, upscale=4):
        super().__init__()
        self.upscale = upscale
        body = [nn.Conv2d(3, num_feat, 3, 1, 1), nn.PReLU(num_parameters=num_feat)]
        for _ in range(num_conv):
            body += [nn.Conv2d(num_feat, num_feat, 3, 1, 1), nn.PReLU(num_parameters=num_feat)]
        body.append(nn.Conv2d(num_feat, 3 * upscale * upscale, 3, 1, 1))
        self.body = nn.ModuleList(body)
        self.upsampler = nn.PixelShuffle(upscale)

    def forward(self, x):
        out = x
        for layer in self.body:
            out = layer(out)
        return self.upsampler(out) + F.interpolate(x, scale_factor=self.upscale, mode="nearest")


def load_general(x4v3_path: str, wdn_path: str, denoise: float, device, half: bool) -> SRVGGNetCompact:
    """realesr-general-x4v3 with Real-ESRGAN's denoise-strength control: its `dni` blends the weights
    denoise * x4v3 + (1 - denoise) * wdn-x4v3 (0 = weak denoise, keeps noise and texture; 1 = full)."""
    a = torch.load(x4v3_path, map_location="cpu", weights_only=True)
    b = torch.load(wdn_path, map_location="cpu", weights_only=True)
    a, b = a.get("params_ema", a.get("params", a)), b.get("params_ema", b.get("params", b))
    net = SRVGGNetCompact()
    net.load_state_dict({k: denoise * a[k] + (1 - denoise) * b[k] for k in a}, strict=True)
    net = net.eval().to(device)
    return net.half() if half else net


# ----------------------------------------------------------------------------------------------
# Output size: 1080 on the short side, exact standard sizes with a minimal centre crop.

ASPECT_TOLERANCE = 0.06  # 832x480 (1.733) is a 16:9 film; 4:3 (1.333) is not


def target_size(w: int, h: int, short_edge: int = 1080) -> tuple[int, int]:
    """16:9-ish -> 1920x1080, 9:16-ish -> 1080x1920, square-ish -> 1080x1080; any other ratio keeps
    its own aspect: short side 1080, long side rounded to an even number."""
    long_std = round(short_edge * 16 / 9)  # 1920
    r = max(w, h) / min(w, h)
    if abs(r - 16 / 9) / (16 / 9) <= ASPECT_TOLERANCE:
        return (long_std, short_edge) if w >= h else (short_edge, long_std)
    if abs(r - 1) <= ASPECT_TOLERANCE:
        return short_edge, short_edge
    s = short_edge / min(w, h)
    return (short_edge, round(h * s / 2) * 2) if w < h else (round(w * s / 2) * 2, short_edge)


def cover_size(w: int, h: int, tw: int, th: int) -> tuple[int, int]:
    """The smallest aspect-preserving resize of (w, h) that covers (tw, th); the excess is centre-cropped."""
    s = max(tw / w, th / h)
    return max(tw, math.ceil(w * s - 1e-6)), max(th, math.ceil(h * s - 1e-6))


def center_crop(x: torch.Tensor, tw: int, th: int) -> torch.Tensor:
    h, w = x.shape[-2:]
    top, left = (h - th) // 2, (w - tw) // 2
    return x[..., top:top + th, left:left + tw]


def upscale_plan(w: int, h: int, tw: int, th: int, mode: str) -> dict:
    """mode: x2plus | general | resize. x2plus on a source whose short side is >= 720 takes the 1.5x
    path: an area downscale to half the cover size, then Real-ESRGAN x2 lands on the cover size
    (running x2 on the full 720p and throwing half away cost 0.87 s a frame)."""
    cw, ch = cover_size(w, h, tw, th)
    if mode == "x2plus" and min(w, h) >= 720:
        return {"mode": mode, "path": "x2plus-1.5x", "pre": (math.ceil(cw / 2), math.ceil(ch / 2)), "cover": (cw, ch)}
    return {"mode": mode, "path": {"x2plus": "x2plus", "general": "general-x4", "resize": "bicubic"}[mode], "pre": None, "cover": (cw, ch)}


@torch.inference_mode()
def upscale(net, frames: torch.Tensor, size: tuple[int, int], mode: str = "x2plus", batch: int = 4, device=None) -> torch.Tensor:
    """frames (N, 3, H, W) float in [0,1] on CPU -> (N, 3, th, tw) uint8 on CPU (cover + centre crop)."""
    if net is not None:
        dev, dtype = next(net.parameters()).device, next(net.parameters()).dtype
    else:
        dev, dtype = device or torch.device("cpu"), torch.float32
    tw, th = size
    plan = upscale_plan(frames.shape[3], frames.shape[2], tw, th, mode)
    cw, ch = plan["cover"]
    out = torch.empty((frames.shape[0], 3, th, tw), dtype=torch.uint8)
    for i in range(0, frames.shape[0], batch):
        x = frames[i:i + batch].to(dev, dtype)
        if plan["pre"]:
            x = F.interpolate(x.float(), size=(plan["pre"][1], plan["pre"][0]), mode="area").to(dtype)
        if mode == "x2plus":
            hh, ww = x.shape[2], x.shape[3]
            ph, pw = hh % 2, ww % 2  # pixel-unshuffle needs even sizes
            if ph or pw:
                x = F.pad(x, (0, pw, 0, ph), mode="replicate")
            y = net(x)[:, :, : hh * 2, : ww * 2].float()
        elif mode == "general":
            y = net(x).float()
        else:
            y = x.float()
        if (y.shape[3], y.shape[2]) != (cw, ch):
            y = F.interpolate(y, size=(ch, cw), mode="bicubic", antialias=True, align_corners=False)
        out[i:i + batch] = (center_crop(y, tw, th).clamp(0, 1) * 255 + 0.5).byte().cpu()
    return out


# ----------------------------------------------------------------------------------------------
# Fine grain: seeded, luma only (the same offset on R, G and B, so no colour noise), strongest in the
# midtones, a touch softened so it reads as grain rather than pixel noise.


@torch.inference_mode()
def add_grain(frames_u8: torch.Tensor, strength: float, device, seed: int = 7, first_index: int = 0, batch: int = 8) -> torch.Tensor:
    if strength <= 0:
        return frames_u8
    k = torch.tensor([1.0, 2.0, 1.0], device=device)
    k = (k[:, None] * k[None, :]) / 16
    k = k.view(1, 1, 3, 3)
    soft_norm = 1 / math.sqrt(float((k ** 2).sum()))  # keep the blurred noise at unit std
    lw = torch.tensor([0.2126, 0.7152, 0.0722], device=device).view(1, 3, 1, 1)
    out = torch.empty_like(frames_u8)
    n, _, h, w = frames_u8.shape
    for i in range(0, n, batch):
        x = frames_u8[i:i + batch].to(device).float() / 255
        noise = torch.stack([torch.randn((1, h, w), generator=torch.Generator(device="cpu").manual_seed(seed * 100_003 + first_index + i + j))
                             for j in range(x.shape[0])]).to(device)
        noise = F.conv2d(F.pad(noise, (1, 1, 1, 1), mode="reflect"), k) * soft_norm
        luma = (x * lw).sum(1, keepdim=True)
        weight = (4 * luma * (1 - luma)).clamp(0, 1).sqrt()  # 0 at black/white, 1 at mid-grey
        out[i:i + batch] = ((x + strength * weight * noise).clamp(0, 1) * 255 + 0.5).byte().cpu()
    return out


# ----------------------------------------------------------------------------------------------
# Retiming. A segment is one shot inside the assembled film: frames [start, start+frames) of the
# 24 fps film, whose source was `src_fps` with `src_frames` frames. Assembly turned a 16 fps clip
# into 24 fps by repeating frames (ffmpeg fps filter); here we recover the source frames and
# synthesise the missing in-betweens with RIFE. Never interpolate across a segment boundary (a cut).


def unique_source_frames(n: int, src_fps: float, src_frames: int | None, fps: float = 24.0, offset: int = 0) -> list[int]:
    """Indices (into a segment of n film frames) of the real source frames, dropping assembly's repeats.
    Assembly's ffmpeg `fps=24` shows source frame floor(j * src_fps / 24) at film frame j (checked
    frame by frame on the fixture's 16 fps clip s2), so source frame k first appears at film frame
    ceil(k * 24 / src_fps). Deterministic: no difference threshold (slow motion is as small as
    encoder noise, so picking the smallest differences chose wrong frames on the fixture).
    offset: the segment starts `offset` film frames into its shot (the part after a dissolve's overlap);
    the first index is then the source frame on screen at that frame (see source_phase)."""
    k0 = int(math.floor(offset * src_fps / fps + 1e-9))
    k1 = int(math.floor((offset + n - 1) * src_fps / fps + 1e-9))
    if src_frames:
        k1 = min(k1, src_frames - 1)
    k1 = max(k1, k0)
    return [min(n - 1, max(0, int(math.ceil(k * fps / src_fps - 1e-9)) - offset)) for k in range(k0, k1 + 1)]


def source_phase(src_fps: float, fps: float = 24.0, offset: int = 0) -> float:
    """Where (in source frames, past the first frame unique_source_frames returns) the segment's frame 0 sits."""
    x = offset * src_fps / fps
    return x - math.floor(x + 1e-9)


def retime_plan(n_src: int, src_fps: float, n_out: int, fps: float = 24.0, snap: float = 0.02, phase: float = 0.0):
    """For each output frame: (i0, i1, t). t == 0 -> copy source frame i0."""
    plan = []
    for j in range(n_out):
        x = j * src_fps / fps + phase
        i0 = min(int(math.floor(x + 1e-9)), n_src - 1)
        t = x - i0
        if i0 >= n_src - 1 or t < snap:
            plan.append((i0, i0, 0.0))
        elif t > 1 - snap:
            plan.append((i0 + 1, i0 + 1, 0.0))
        else:
            plan.append((i0, i0 + 1, t))
    return plan


class Rife:
    """Practical-RIFE 4.26 IFNet (train_log/IFNet_HDv3.py from the release zip)."""

    def __init__(self, flownet_dir: str, device, half: bool):
        import importlib.util

        # IFNet_HDv3 does `from model.warplayer import warp`: the Practical-RIFE repo must be on sys.path
        spec = importlib.util.spec_from_file_location("IFNet_HDv3", f"{flownet_dir}/train_log/IFNet_HDv3.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        self.net = mod.IFNet()
        sd = torch.load(f"{flownet_dir}/train_log/flownet.pkl", map_location="cpu", weights_only=True)
        sd = {k.replace("module.", ""): v for k, v in sd.items() if "module." in k} or sd  # as RIFE_HDv3.load_model
        # training-only parts (distillation teacher, time embedding head) aren't in the inference IFNet
        sd = {k: v for k, v in sd.items() if not k.startswith(("teacher.", "caltime."))}
        self.net.load_state_dict(sd, strict=True)
        self.net = self.net.eval().to(device)
        self.half = half
        if half:
            self.net = self.net.half()
        self.device = device

    @torch.inference_mode()
    def __call__(self, a: torch.Tensor, b: torch.Tensor, t: float) -> torch.Tensor:
        """a, b: (3, H, W) float [0,1] CPU -> (3, H, W) float [0,1] CPU."""
        _, h, w = a.shape
        ph, pw = (128 - h % 128) % 128, (128 - w % 128) % 128  # as Practical-RIFE inference_video (scale 1)
        dtype = torch.float16 if self.half else torch.float32
        x0 = F.pad(a[None].to(self.device, dtype), (0, pw, 0, ph))
        x1 = F.pad(b[None].to(self.device, dtype), (0, pw, 0, ph))
        scale_list = [16, 8, 4, 2, 1]  # 4.25+: five flow blocks
        out = self.net(torch.cat((x0, x1), 1), t, scale_list)
        mid = out[2][-1] if isinstance(out, tuple) else out
        return mid[0, :, :h, :w].float().clamp(0, 1).cpu()


def segment_timing(src_fps: float, speed: float = 1.0, fps: float = 24.0, raw: bool = False) -> tuple[float, bool]:
    """(effective source fps inside the film, dedupe?) for one segment. A speed change (the editor's setpts,
    0.5 = half speed) shows the source at src_fps * speed frames per second of film time, so slow motion is
    retimed from the real source frames (RIFE fills the gaps) instead of assembly's repeats. When that rate is
    >= the film rate, every film frame is already a distinct source frame sampled at the film rate (assembly's
    fps filter dropped the rest): treat the segment as a clean `fps` sequence, nothing to dedupe. A raw clip
    (segments=None) is its own source at src_fps: no repeats to remove."""
    if raw:
        return float(src_fps), False
    eff = float(src_fps) * float(speed or 1.0)
    if eff >= fps - 0.01:
        return float(fps), False
    return eff, True


def blend_plan(n_src: int, src_fps: float, n_out: int, fps: float = 24.0, phase: float = 0.0):
    """Motion blur (FINISH_MOTION_BLUR): retime to 2 x fps (16 -> 48 is a clean 3x: two in-betweens per source
    pair), then output frame k = the average of intermediate frames 2k and 2k+1, a synthetic 180-degree shutter.
    Returns, per output frame, the pair of (i0, i1, t) entries (retime_plan's form) to average."""
    p = retime_plan(n_src, src_fps, 2 * n_out, 2 * fps, phase=phase)
    return [(p[2 * k], p[2 * k + 1]) for k in range(n_out)]


def retime_segment(rife, seg: torch.Tensor, src_fps: float, src_frames: int | None, dedupe: bool, n_out: int, fps: float = 24.0,
                   motion_blur: bool = False, offset: int = 0):
    """seg (N,3,H,W) float -> (n_out,3,H,W) float at `fps`. Returns (frames, synthesised count).
    motion_blur: via the 2 x fps intermediate, blended in pairs (blend_plan); never reaches past this segment."""
    src = seg[unique_source_frames(seg.shape[0], src_fps, src_frames, fps, offset)] if dedupe else seg
    phase = source_phase(src_fps, fps, offset) if dedupe else 0.0
    cache, made = {}, 0

    def frame(i0, i1, t):
        nonlocal made
        if t == 0.0:
            return src[i0]
        key = (i0, round(t, 6))
        if key not in cache:
            cache[key] = rife(src[i0], src[i1], t)
            made += 1
        return cache[key]

    if motion_blur:
        out = [(frame(*a) + frame(*b)) * 0.5 for a, b in blend_plan(src.shape[0], src_fps, n_out, fps, phase)]
    else:
        out = [frame(*e) for e in retime_plan(src.shape[0], src_fps, n_out, fps, phase=phase)]
    return torch.stack(out), made


# ----------------------------------------------------------------------------------------------
# Grade: one 3D LUT built from curves (no reference image, no named look).

GRADE = {
    "contrast": 0.25,       # blend toward a logistic S-curve on luma, above the pivot (0 = none)
    "contrast_low": 0.06,   # ... and below it: soft, so dark interiors keep their detail (v2: was 0.25)
    "shadow_lift": 0.035,   # a bump that opens the low shadows (peaks around 0.13, gone by 0.4) (v2)
    "pivot": 0.48,          # S-curve pivot (a touch below 0.5 keeps faces from darkening)
    "toe": 0.022,           # output black: input black lands here (v2: was 0.012; the room's blacks crushed)
    "knee": 0.80,           # highlight roll-off starts here ...
    "white": 0.97,          # ... and input white lands here (no clipped skies)
    "saturation": 0.90,     # global saturation
    "skin_saturation": 0.98,  # hues around skin (orange, ~15-45 deg) keep almost all of theirs
    "split": 0.012,         # cool shadows / warm highlights, very small
}


def _tone(y: np.ndarray, g=GRADE) -> np.ndarray:
    y = np.clip(y, 0, 1)
    # S-curve: a normalised logistic around the pivot (0 -> 0, 1 -> 1), blended in gently
    p, a = g["pivot"], 6.0
    sig = lambda v: 1 / (1 + np.exp(-a * (v - p)))  # noqa: E731
    s = (sig(y) - sig(0.0)) / (sig(1.0) - sig(0.0))
    y = y + np.where(y < p, g["contrast_low"], g["contrast"]) * (s - y)
    # open the low shadows: y * (1 - y/0.4)^2 is 0 at black, peaks near 0.13 and is 0 again by 0.4
    lo = np.clip(1 - y / 0.4, 0, 1)
    y = y + g["shadow_lift"] * 6.75 * y * lo ** 2  # 6.75 normalises the bump's peak to 1
    # soft highlight shoulder: above the knee a rational roll-off (slope 1 at the knee, so no kink)
    # that lands input white on `white` instead of clipping
    k, wpt = g["knee"], g["white"]
    top = 1 - k  # how far above the knee input white sits (the S-curve keeps 1 at 1)
    s_ = top * (wpt - k) / (top - (wpt - k))
    over = np.maximum(y - k, 0)
    y = np.where(y > k, k + over / (1 + over / s_), y)
    # toe
    return g["toe"] + (1 - g["toe"]) * y


def build_lut(n: int = 33, g=GRADE) -> np.ndarray:
    """(n, n, n, 3) float32, indexed [r][g][b] -> rgb out."""
    r, gg, b = np.meshgrid(*(np.linspace(0, 1, n),) * 3, indexing="ij")
    rgb = np.stack([r, gg, b], -1)
    luma = rgb @ np.array([0.2126, 0.7152, 0.0722])
    new_luma = _tone(luma, g)
    # tone on luma, keep chroma ratios (no hue shifts from the curve)
    scale = np.where(luma > 1e-4, new_luma / np.maximum(luma, 1e-4), 1.0)[..., None]
    out = rgb * scale
    out = np.where(luma[..., None] > 1e-4, out, new_luma[..., None])
    # saturation, with skin hues protected
    mx, mn = rgb.max(-1), rgb.min(-1)
    d = np.maximum(mx - mn, 1e-6)
    hue = np.where(mx == rgb[..., 0], ((rgb[..., 1] - rgb[..., 2]) / d) % 6,
                   np.where(mx == rgb[..., 1], (rgb[..., 2] - rgb[..., 0]) / d + 2, (rgb[..., 0] - rgb[..., 1]) / d + 4)) * 60
    skin = np.clip(1 - np.abs(hue - 30) / 25, 0, 1) * (mx - mn > 0.02)
    sat = g["saturation"] + (g["skin_saturation"] - g["saturation"]) * skin
    ol = (out @ np.array([0.2126, 0.7152, 0.0722]))[..., None]
    out = ol + (out - ol) * sat[..., None]
    # tiny split: shadows a hair cooler, highlights a hair warmer, weighted away from the midtones
    w_sh = np.clip(1 - new_luma / 0.35, 0, 1)[..., None]
    w_hi = np.clip((new_luma - 0.65) / 0.35, 0, 1)[..., None]
    sp = g["split"]
    out = out + sp * w_sh * np.array([-1.0, 0.0, 1.0]) + sp * w_hi * np.array([1.0, 0.3, -1.0])
    return np.clip(out, 0, 1).astype(np.float32)


def lut_to_cube(lut: np.ndarray, title: str = "frameloop finish grade") -> str:
    """.cube text (red fastest), loadable by ffmpeg lut3d."""
    n = lut.shape[0]
    lines = [f'TITLE "{title}"', f"LUT_3D_SIZE {n}", "DOMAIN_MIN 0 0 0", "DOMAIN_MAX 1 1 1"]
    for bi in range(n):
        for gi in range(n):
            for ri in range(n):
                r, g, b = lut[ri, gi, bi]
                lines.append(f"{r:.6f} {g:.6f} {b:.6f}")
    return "\n".join(lines) + "\n"


@torch.inference_mode()
def apply_lut(frames_u8: torch.Tensor, lut: np.ndarray, device, batch: int = 8) -> torch.Tensor:
    """frames (N,3,H,W) uint8 CPU -> graded uint8 CPU, trilinear lookup on the device."""
    # grid_sample 3D: input (1, C, D, H, W) with D=b, H=g, W=r; grid (..., 3) = (x=r, y=g, z=b) in [-1, 1]
    vol = torch.from_numpy(lut).permute(3, 2, 1, 0)[None].to(device)  # (1, 3, b, g, r)
    out = torch.empty_like(frames_u8)
    for i in range(0, frames_u8.shape[0], batch):
        x = frames_u8[i:i + batch].to(device).float() / 255  # (B,3,H,W)
        B, _, H, W = x.shape
        grid = (x.permute(0, 2, 3, 1) * 2 - 1).reshape(1, B, H, W, 3)  # (x=r, y=g, z=b)
        y = F.grid_sample(vol, grid, mode="bilinear", padding_mode="border", align_corners=True)  # (1,3,B,H,W)
        out[i:i + batch] = (y[0].permute(1, 0, 2, 3).clamp(0, 1) * 255 + 0.5).byte().cpu()
    return out


# ----------------------------------------------------------------------------------------------
# Grade v3 (GRADE_V3=1, off until the owner approves): the v2 grade lifted the shadows (shadow_lift + a 0.022 toe ->
# milky blacks) and pushed every shot the same cool-shadow way (a global teal cast). v3 keeps the black point
# (input black -> output black), keeps contrast on both sides of the pivot, has no global split, and gives each
# PLACE its own look from its light / time of day (the worker sends one look per segment).

GRADE_V3 = {
    "contrast": 0.22,       # S-curve above the pivot
    "contrast_low": 0.18,   # ... and below: close to the top, so contrast is kept (v2 was 0.06 + a lift)
    "shadow_lift": 0.0,     # no lift: blacks stay black
    "pivot": 0.46,
    "toe": 0.0,             # input black lands on output black (no milky blacks)
    "knee": 0.82,
    "white": 0.98,
    "saturation": 0.96,
    "skin_saturation": 1.0,
    "split": 0.0,           # no global cool-shadow / warm-highlight split (the teal lift)
}

# Per-place looks. gain: white balance on mids/highlights (blacks are never tinted, so they stay neutral black);
# sat: saturation scale on top of the base; contrast: added to both contrast terms.
PLACE_LOOKS = {
    "neutral":    {"gain": (1.00, 1.00, 1.00), "sat": 1.00, "contrast": 0.00},
    "golden":     {"gain": (1.05, 1.01, 0.92), "sat": 1.04, "contrast": 0.02},   # warm sun, sunset, firelight
    "blue_dusk":  {"gain": (0.94, 0.98, 1.07), "sat": 0.94, "contrast": 0.02},   # blue hour, moonlight
    "overcast":   {"gain": (0.99, 1.00, 1.01), "sat": 0.90, "contrast": -0.04},  # soft, flat sky light
    "neon_night": {"gain": (1.02, 0.97, 1.04), "sat": 1.08, "contrast": 0.05},   # saturated practicals, deep blacks
}


def look_params(look: str | None) -> dict:
    return PLACE_LOOKS.get(look or "neutral", PLACE_LOOKS["neutral"])


def build_lut_v3(look: str | None = "neutral", n: int = 33) -> np.ndarray:
    """(n, n, n, 3) float32 [r][g][b] -> rgb, for one place look. Black stays black; grey stays grey in 'neutral'."""
    lp = look_params(look)
    g = dict(GRADE_V3)
    g["contrast"] = max(0.0, g["contrast"] + lp["contrast"])
    g["contrast_low"] = max(0.0, g["contrast_low"] + lp["contrast"])
    r, gg, b = np.meshgrid(*(np.linspace(0, 1, n),) * 3, indexing="ij")
    rgb = np.stack([r, gg, b], -1)
    W = np.array([0.2126, 0.7152, 0.0722])
    luma = rgb @ W
    new_luma = _tone(luma, g)
    scale = np.where(luma > 1e-4, new_luma / np.maximum(luma, 1e-4), 1.0)[..., None]
    out = np.where(luma[..., None] > 1e-4, rgb * scale, new_luma[..., None])
    # saturation (base x look), skin hues protected
    mx, mn = rgb.max(-1), rgb.min(-1)
    d = np.maximum(mx - mn, 1e-6)
    hue = np.where(mx == rgb[..., 0], ((rgb[..., 1] - rgb[..., 2]) / d) % 6,
                   np.where(mx == rgb[..., 1], (rgb[..., 2] - rgb[..., 0]) / d + 2, (rgb[..., 0] - rgb[..., 1]) / d + 4)) * 60
    skin = np.clip(1 - np.abs(hue - 30) / 25, 0, 1) * (mx - mn > 0.02)
    sat = (g["saturation"] + (g["skin_saturation"] - g["saturation"]) * skin) * lp["sat"]
    sat = np.where(skin > 0, np.minimum(sat, 1.04), sat)  # skin never pushed far, in any look
    ol = (out @ W)[..., None]
    out = ol + (out - ol) * sat[..., None]
    # the look's white balance, faded in from the shadows (0 at black, full from luma 0.25): blacks stay neutral
    w = np.clip(new_luma / 0.25, 0, 1)[..., None]
    gain = np.array(lp["gain"])
    out = out * (1 + (gain - 1) * w)
    # keep the luma the tone curve chose (the gain moves hue, not exposure)
    nl = out @ W
    out = out * np.where(nl > 1e-4, new_luma / np.maximum(nl, 1e-4), 1.0)[..., None]
    return np.clip(out, 0, 1).astype(np.float32)


def segment_looks(segments: list | None, n_frames: int) -> list[tuple[int, int, str]]:
    """[(start, end, look)] output-frame ranges from the segments' `frames` + `look`; one neutral range when the
    segments don't add up to the film (timing was left alone) or carry no look."""
    if not segments or sum(int(s["frames"]) for s in segments) != n_frames:
        return [(0, n_frames, "neutral")]
    out, pos = [], 0
    for s in segments:
        k = int(s["frames"])
        look = s.get("look") if s.get("look") in PLACE_LOOKS else "neutral"
        out.append((pos, pos + k, look))
        pos += k
    return out


def apply_grade_v3(frames_u8: torch.Tensor, segments: list | None, device, luts: dict | None = None, batch: int = 8) -> torch.Tensor:
    """Grade v3: each segment's frames through its own place look's LUT (built once per look)."""
    luts = {} if luts is None else luts
    out = torch.empty_like(frames_u8)
    for a, z, look in segment_looks(segments, frames_u8.shape[0]):
        if z <= a:
            continue
        if look not in luts:
            luts[look] = build_lut_v3(look)
        out[a:z] = apply_lut(frames_u8[a:z], luts[look], device, batch=batch)
    return out
