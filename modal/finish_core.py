"""
A7 finishing core: the pure processing used by modal/frameloop_finish.py (and runnable locally on
CPU for checks). No Modal import here.

  upscale      Real-ESRGAN x2plus (RRDBNet, BSD-3-Clause weights + code) then an antialiased
               bicubic resize to the exact target (short edge 1080 at the film's own aspect)
  interpolate  Practical-RIFE 4.26 (MIT, weights under the same MIT licence per its README),
               per segment, never across a cut: 16 fps Wan clips -> 24 fps
  grade        one 3D LUT we generate here (gentle S-curve, highlight roll-off, slightly lower
               saturation with skin hues protected, a very small cool-shadow / warm-highlight split)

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


def target_size(w: int, h: int, short_edge: int = 1080) -> tuple[int, int]:
    """The film's own aspect, short edge = 1080 (16:9 -> 1920x1080, 9:16 -> 1080x1920). Even sizes."""
    s = short_edge / min(w, h)
    tw, th = round(w * s / 2) * 2, round(h * s / 2) * 2
    return tw, th


@torch.inference_mode()
def upscale(net: RRDBNet, frames: torch.Tensor, size: tuple[int, int], batch: int = 4) -> torch.Tensor:
    """frames (N, 3, H, W) float in [0,1] on CPU -> (N, 3, th, tw) uint8 on CPU."""
    dev = next(net.parameters()).device
    dtype = next(net.parameters()).dtype
    tw, th = size
    out = torch.empty((frames.shape[0], 3, th, tw), dtype=torch.uint8)
    for i in range(0, frames.shape[0], batch):
        x = frames[i:i + batch].to(dev, dtype)
        # pixel-unshuffle needs even sizes
        ph, pw = x.shape[2] % 2, x.shape[3] % 2
        if ph or pw:
            x = F.pad(x, (0, pw, 0, ph), mode="replicate")
        y = net(x)[:, :, : frames.shape[2] * 2, : frames.shape[3] * 2].float()
        y = F.interpolate(y, size=(th, tw), mode="bicubic", antialias=True, align_corners=False)
        out[i:i + batch] = (y.clamp(0, 1) * 255 + 0.5).byte().cpu()
    return out


# ----------------------------------------------------------------------------------------------
# Retiming. A segment is one shot inside the assembled film: frames [start, start+frames) of the
# 24 fps film, whose source was `src_fps` with `src_frames` frames. Assembly turned a 16 fps clip
# into 24 fps by repeating frames (ffmpeg fps filter); here we recover the source frames and
# synthesise the missing in-betweens with RIFE. Never interpolate across a segment boundary (a cut).


def unique_source_frames(n: int, src_fps: float, src_frames: int | None, fps: float = 24.0) -> list[int]:
    """Indices (into a segment of n film frames) of the real source frames, dropping assembly's repeats.
    Assembly's ffmpeg `fps=24` shows source frame floor(j * src_fps / 24) at film frame j (checked
    frame by frame on the fixture's 16 fps clip s2), so source frame k first appears at film frame
    ceil(k * 24 / src_fps). Deterministic: no difference threshold (slow motion is as small as
    encoder noise, so picking the smallest differences chose wrong frames on the fixture)."""
    k_count = int(math.floor((n - 1) * src_fps / fps + 1e-9)) + 1
    if src_frames:
        k_count = min(k_count, src_frames)
    return [min(n - 1, int(math.ceil(k * fps / src_fps - 1e-9))) for k in range(k_count)]


def retime_plan(n_src: int, src_fps: float, n_out: int, fps: float = 24.0, snap: float = 0.02):
    """For each output frame: (i0, i1, t). t == 0 -> copy source frame i0."""
    plan = []
    for j in range(n_out):
        x = j * src_fps / fps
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


def retime_segment(rife, seg: torch.Tensor, src_fps: float, src_frames: int | None, dedupe: bool, n_out: int, fps: float = 24.0):
    """seg (N,3,H,W) float -> (n_out,3,H,W) float at `fps`. Returns (frames, synthesised count)."""
    src = seg[unique_source_frames(seg.shape[0], src_fps, src_frames, fps)] if dedupe else seg
    plan = retime_plan(src.shape[0], src_fps, n_out, fps)
    out, made = [], 0
    for i0, i1, t in plan:
        if t == 0.0:
            out.append(src[i0])
        else:
            out.append(rife(src[i0], src[i1], t))
            made += 1
    return torch.stack(out), made


# ----------------------------------------------------------------------------------------------
# Grade: one 3D LUT built from curves (no reference image, no named look).

GRADE = {
    "contrast": 0.25,       # blend toward a logistic S-curve on luma (0 = none)
    "pivot": 0.48,          # S-curve pivot (a touch below 0.5 keeps faces from darkening)
    "toe": 0.012,           # black lift so shadows don't crush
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
    y = y + g["contrast"] * (s - y)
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
