"""
A7 look-review panels, built locally from the bench outputs (free: ffmpeg + Pillow, no Modal).

  python3 modal/a7_panels.py          -> out/a7/faces/panels/*.png

Face panels: the woman's face cropped from the original and from every arm at the same spot, each arm
crop scaled x2 with nearest neighbour (no smoothing), the original scaled to the same size with
nearest neighbour, side by side, labelled. Plus the grade change on the dark-room still (v1 vs v2).
"""
import os
import subprocess
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0, os.path.dirname(__file__))
import finish_core as fc  # noqa: E402

FIX = "evals/golden/fixtures/mountain-wanderer"
FACES = "out/a7/faces"
OUT = f"{FACES}/panels"
ARMS = [("native", "smoothing + grade (own size)"), ("0_lanczos", "0: lanczos"), ("A_x2plus", "A: x2plus + grain"),
        ("B_general", "B: general dn0.2 + grain"), ("C_lanczos_sharp", "C: lanczos + unsharp + grain")]
# face box in the original film (832x480): the face sits at about the same place in all three shots
FILM_BOX = (391, 42, 72, 72)
# (source, label, original file, original frame index, output frame index)
SHOTS = [
    ("film", "s1 wide, 2.0 s", f"{FIX}/film.mp4", 48, 48),
    ("film", "s2, 4.5 s: green smudge on her right eye", f"{FIX}/film.mp4", 108, 108),
    ("film", "s3, 8.0 s", f"{FIX}/film.mp4", 192, 192),
    ("s2", "raw clip s2 (720p, 16 fps), 0.5 s: green smudge", f"{FIX}/clips/s2.mp4", 8, 12),
    ("s2", "raw clip s2, 1.5 s", f"{FIX}/clips/s2.mp4", 24, 36),
]


def frame(path: str, n: int) -> Image.Image:
    w, h = (int(x) for x in subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                                            "-of", "csv=p=0", path], capture_output=True, text=True, check=True).stdout.strip().split(","))
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-vf", f"select=eq(n\\,{n})", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         capture_output=True, check=True).stdout
    return Image.frombytes("RGB", (w, h), raw[: w * h * 3])


def box_for(src_w: int, src_h: int, out_w: int, out_h: int, box):
    """Map a box from a source frame to an output frame made by cover-resize + centre crop."""
    x, y, bw, bh = box
    s = max(out_w / src_w, out_h / src_h)
    ox, oy = (src_w * s - out_w) / 2, (src_h * s - out_h) / 2
    return round(x * s - ox), round(y * s - oy), round(bw * s), round(bh * s)


def film_to_clip(box, cw: int, ch: int, fw: int = 832, fh: int = 480):
    """Inverse of assembly's cover-scale + centre crop: a box in the film -> the same spot in the raw clip."""
    s = max(fw / cw, fh / ch)
    ox, oy = (cw * s - fw) / 2, (ch * s - fh) / 2
    x, y, bw, bh = box
    return round((x + ox) / s), round((y + oy) / s), round(bw / s), round(bh / s)


def font(size=22):
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def labelled_row(tiles, title: str) -> Image.Image:
    pad, top = 8, 64
    w = sum(t.width for t, _ in tiles) + pad * (len(tiles) + 1)
    h = max(t.height for t, _ in tiles) + top + pad
    img = Image.new("RGB", (w, h), (18, 18, 18))
    d = ImageDraw.Draw(img)
    d.text((pad, 6), title, fill=(255, 255, 255), font=font(24))
    x = pad
    for t, lab in tiles:
        img.paste(t, (x, top))
        d.text((x, top - 26), lab, fill=(230, 230, 230), font=font(18))
        x += t.width + pad
    return img


def main():
    os.makedirs(OUT, exist_ok=True)
    for i, (src, title, orig_path, n_orig, n_out) in enumerate(SHOTS, 1):
        orig = frame(orig_path, n_orig)
        # face box in this source's own pixels (the raw 720p clip was scaled to 832x480 in the film)
        box = FILM_BOX if src == "film" else film_to_clip(FILM_BOX, orig.width, orig.height)
        tiles = []
        arm_imgs = {}
        for arm, _ in ARMS:
            p = f"{FACES}/{src}_{arm}.mp4"
            if os.path.exists(p):
                arm_imgs[arm] = frame(p, n_out)
        # display size: an x2 nearest of the 1080p arms' crop
        ref = next((im for a, im in arm_imgs.items() if a != "native"), None)
        disp = box_for(orig.width, orig.height, ref.width, ref.height, box)[2] * 2 if ref else box[2] * 4
        x, y, bw, bh = box
        tiles.append((orig.crop((x, y, x + bw, y + bh)).resize((disp, disp), Image.NEAREST), "original"))
        for arm, lab in ARMS:
            im = arm_imgs.get(arm)
            if im is None:
                continue
            ax, ay, abw, abh = box_for(orig.width, orig.height, im.width, im.height, box)
            crop = im.crop((ax, ay, ax + abw, ay + abh))
            # arms at 1080p: x2 nearest; the own-size arm to the same display size, nearest
            tiles.append((crop.resize((disp, disp), Image.NEAREST), lab))
        labelled_row(tiles, f"{title}  (face crops; 1080p arms x2 nearest, others nearest to the same size)").save(f"{OUT}/face_{i}_{src}.png")
        print(f"{OUT}/face_{i}_{src}.png")

    # grade change on the dark room (s2 at 5.0 s): original, grade v1, grade v2 (applied here to the
    # original frame with finish_core, so only the grade differs), and the pipeline's own output
    import torch

    room = frame(f"{FIX}/film.mp4", 120)
    v1 = dict(fc.GRADE, contrast_low=fc.GRADE["contrast"], shadow_lift=0.0, toe=0.012)
    t = torch.from_numpy(np.asarray(room).copy()).permute(2, 0, 1)[None]
    g1 = fc.apply_lut(t, fc.build_lut(33, v1), "cpu")[0].permute(1, 2, 0).numpy()
    g2 = fc.apply_lut(t, fc.build_lut(33), "cpu")[0].permute(1, 2, 0).numpy()
    tiles = [(room, "original"), (Image.fromarray(g1), "grade v1 (first review)"), (Image.fromarray(g2), "grade v2 (shadows lifted)")]
    labelled_row(tiles, "Grade on the dark room (s2, 5.0 s), film size").save(f"{OUT}/grade_room_v1_v2.png")
    print(f"{OUT}/grade_room_v1_v2.png")

    # lips: mean saturation / hue in a small box, original vs each arm (is the red from the grade or the upscaler?)
    lips_box = (419, 96, 16, 7)  # s1 at 2.0 s, around the mouth in the original 832x480
    def stats(im, b):
        x, y, bw, bh = b
        a = np.asarray(im.crop((x, y, x + bw, y + bh))).reshape(-1, 3).astype(float) / 255
        mx, mn = a.max(1), a.min(1)
        sat = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-6), 0)
        return {"r": round(float(a[:, 0].mean()), 3), "g": round(float(a[:, 1].mean()), 3), "b": round(float(a[:, 2].mean()), 3), "sat": round(float(sat.mean()), 3)}
    orig = frame(f"{FIX}/film.mp4", 48)
    rows = {"original": stats(orig, lips_box)}
    t = torch.from_numpy(np.asarray(orig).copy()).permute(2, 0, 1)[None]
    rows["original + grade v2 only"] = stats(Image.fromarray(fc.apply_lut(t, fc.build_lut(33), "cpu")[0].permute(1, 2, 0).numpy()), lips_box)
    for arm, _ in ARMS:
        p = f"{FACES}/film_{arm}.mp4"
        if os.path.exists(p):
            im = frame(p, 48)
            rows[arm] = stats(im, box_for(832, 480, im.width, im.height, lips_box))
    with open(f"{OUT}/lips_stats.txt", "w") as f:
        for k, v in rows.items():
            f.write(f"{k:28s} {v}\n")
    print(open(f"{OUT}/lips_stats.txt").read())


def label_png(text: str, path: str, w: int, h: int = 1080):
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    f = font(46)
    tw = d.textlength(text, font=f)
    d.rectangle((16, 16, 16 + tw + 28, 16 + 70), fill=(0, 0, 0, 130))
    d.text((30, 26), text, fill=(255, 255, 255, 255), font=f)
    img.save(path)


def ab_outputs():
    """out/a7/ab/: side_by_side_ab.mp4 (A | B, labelled) and still rows (original | A | B), v2 grade, same grain."""
    ab = "out/a7/ab"
    os.makedirs(ab, exist_ok=True)
    a, b = f"{FACES}/film_A_x2plus.mp4", f"{FACES}/film_B_general.mp4"
    la, lb = f"{ab}/_label_a.png", f"{ab}/_label_b.png"
    label_png("A: x2plus + grain", la, 1920)
    label_png("B: general x4v3 (denoise 0.2) + grain", lb, 1920)
    fc_ = "[0:v][2:v]overlay=0:0[l];[1:v][3:v]overlay=0:0[r];[l][r]hstack=inputs=2,format=yuv420p[v]"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", a, "-i", b, "-i", la, "-i", lb, "-filter_complex", fc_, "-map", "[v]", "-map", "0:a?",
                    "-c:v", "libx264", "-preset", "fast", "-crf", "20", "-c:a", "copy", "-movflags", "+faststart", f"{ab}/side_by_side_ab.mp4"], check=True)
    for path in (la, lb):
        os.remove(path)
    print(f"{ab}/side_by_side_ab.mp4")
    for i, n in enumerate((36, 120, 204), 1):  # 1.5 s, 5.0 s, 8.5 s
        orig = frame(f"{FIX}/film.mp4", n).resize((1920, 1108), Image.LANCZOS).crop((0, 14, 1920, 1094))
        tiles = [(orig.resize((960, 540), Image.LANCZOS), "original (lanczos to 1080p)"),
                 (frame(a, n).resize((960, 540), Image.LANCZOS), "A: x2plus + grain"),
                 (frame(b, n).resize((960, 540), Image.LANCZOS), "B: general dn0.2 + grain")]
        labelled_row(tiles, f"still {i}: {n / 24:.1f} s (half size; see out/a7/faces/panels for 2x face crops)").save(f"{ab}/still_{i}_original_A_B.png")
        for name, im in (("original", orig), ("A", frame(a, n)), ("B", frame(b, n))):
            im.save(f"{ab}/still_{i}_{name}.png")
        print(f"{ab}/still_{i}_original_A_B.png")


if __name__ == "__main__":
    main()
    ab_outputs()
