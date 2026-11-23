"""Checks for modal/finish_core.py (CPU, no weights, no Modal): python3 -m unittest modal/test_finish_core.py
Needs torch + numpy locally; it is not part of `pnpm test`."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))

import math  # noqa: E402

import numpy as np  # noqa: E402
import torch  # noqa: E402

import finish_core as fc  # noqa: E402


class SizeMath(unittest.TestCase):
    def test_standard_sizes(self):
        self.assertEqual(fc.target_size(832, 480), (1920, 1080))
        self.assertEqual(fc.target_size(480, 832), (1080, 1920))
        self.assertEqual(fc.target_size(1280, 720), (1920, 1080))
        self.assertEqual(fc.target_size(720, 1280), (1080, 1920))
        self.assertEqual(fc.target_size(1024, 1024), (1080, 1080))

    def test_other_ratios_keep_their_aspect_without_crop(self):
        self.assertEqual(fc.target_size(640, 480), (1440, 1080))  # 4:3
        self.assertEqual(fc.target_size(480, 640), (1080, 1440))
        self.assertEqual(fc.target_size(1000, 400), (2700, 1080))  # 2.5:1
        w, h = 640, 480
        self.assertEqual(fc.cover_size(w, h, *fc.target_size(w, h)), fc.target_size(w, h))

    def test_cover_then_minimal_centre_crop(self):
        # 832x480 is a touch narrower than 16:9: width decides, 28 rows are cropped
        self.assertEqual(fc.cover_size(832, 480, 1920, 1080), (1920, 1108))
        self.assertEqual(fc.cover_size(480, 832, 1080, 1920), (1108, 1920))
        self.assertEqual(fc.cover_size(1280, 720, 1920, 1080), (1920, 1080))

    def test_upscale_lands_on_the_exact_size(self):
        x = torch.rand(2, 3, 48, 83)  # odd, non-standard
        y = fc.upscale(None, x, (192, 108), mode="resize")
        self.assertEqual(tuple(y.shape), (2, 3, 108, 192))
        self.assertEqual(y.dtype, torch.uint8)

    def test_720p_takes_the_15x_path(self):
        p = fc.upscale_plan(1280, 720, 1920, 1080, "x2plus")
        self.assertEqual(p["path"], "x2plus-1.5x")
        self.assertEqual(p["pre"], (960, 540))
        self.assertEqual(fc.upscale_plan(832, 480, 1920, 1080, "x2plus")["pre"], None)


class Retiming(unittest.TestCase):
    def test_assembly_repeat_pattern_16_to_24(self):
        # source frame k first shows at film frame ceil(1.5 k): 0, 2, 3, 5, 6, ...
        u = fc.unique_source_frames(74, 16, 49)
        self.assertEqual(len(u), 49)
        self.assertEqual(u[:6], [0, 2, 3, 5, 6, 8])

    def test_plan_synthesises_thirds(self):
        plan = fc.retime_plan(49, 16, 74)
        self.assertEqual([round(t, 3) for _, _, t in plan[:4]], [0.0, 0.667, 0.333, 0.0])


class MotionBlur(unittest.TestCase):
    def test_16_to_48_is_a_clean_3x_then_pairs(self):
        bp = fc.blend_plan(49, 16, 74)
        self.assertEqual(len(bp), 74)
        # 48 fps frame m sits at source position m/3: output k averages m = 2k and 2k+1
        pos = [i0 + t for pair in bp[:3] for i0, _, t in pair]
        self.assertEqual([round(x, 3) for x in pos], [0.0, 0.333, 0.667, 1.0, 1.333, 1.667])
        self.assertTrue(all(i1 - i0 <= 1 for pair in bp for i0, i1, _ in pair))
        self.assertTrue(all(i1 <= 48 for pair in bp for _, i1, _ in pair))  # never past the segment

    def test_blend_is_the_average_of_the_pair_and_stays_inside_the_segment(self):
        seg = torch.arange(5, dtype=torch.float32).view(5, 1, 1, 1).expand(5, 3, 2, 2).clone() / 10
        lerp = lambda a, b, t: a + (b - a) * t  # noqa: E731  (a linear stand-in for RIFE)
        out, made = fc.retime_segment(lerp, seg, 16, None, False, 7, 24, motion_blur=True)
        self.assertEqual(out.shape[0], 7)
        # frame 0 = mean(src 0, src 1/3) = 1/6 of a step; frame 1 = mean(2/3, 1) = 5/6
        self.assertAlmostEqual(out[0, 0, 0, 0].item(), 0.1 / 6, places=5)
        self.assertAlmostEqual(out[1, 0, 0, 0].item(), 0.1 * 5 / 6, places=5)
        self.assertLessEqual(out.max().item(), 0.4 + 1e-6)
        self.assertGreater(made, 0)

    def test_every_source_fps_and_speed_conforms(self):
        self.assertEqual(fc.segment_timing(16), (16.0, True))
        self.assertEqual(fc.segment_timing(24), (24.0, False))
        self.assertEqual(fc.segment_timing(30), (24.0, False))  # assembly already sampled it at 24
        self.assertEqual(fc.segment_timing(16, 0.5), (8.0, True))  # slow motion: real in-betweens, not repeats
        self.assertEqual(fc.segment_timing(16, 2.0), (24.0, False))
        self.assertEqual(fc.segment_timing(30, raw=True), (30.0, False))
        # 24 fps (Veo / end card / morph bridge) -> 48 is one in-between per pair, then blended
        bp = fc.blend_plan(24, 24, 24)
        self.assertEqual([round(t, 3) for _, _, t in bp[0]], [0.0, 0.5])

    def test_slow_motion_uses_the_real_source_frames(self):
        # 1 s of a 16 fps clip at speed 0.5 = 48 film frames; assembly shows source k first at film frame 3k
        eff, dedupe = fc.segment_timing(16, 0.5)
        u = fc.unique_source_frames(48, eff, 16)
        self.assertEqual(u[:4], [0, 3, 6, 9])
        self.assertEqual(len(u), 16)
        self.assertEqual(len(fc.blend_plan(len(u), eff, 48)), 48)


class TransitionOffset(unittest.TestCase):
    def test_a_shot_after_a_dissolve_keeps_its_source_timing(self):
        """The part of a 16 fps shot after a 7-frame whip overlap: film frame j of the shot shows source
        floor(j * 16 / 24); the segment starts 7 frames in. Recovered frames are consecutive and the retime
        lands every output frame on its true source position (a linear stand-in for RIFE)."""
        o, n = 7, 60
        val = lambda j: math.floor((j + o) * 16 / 24)  # noqa: E731
        seg = torch.tensor([float(val(j)) for j in range(n)]).view(n, 1, 1, 1).expand(n, 3, 1, 1).clone()
        u = fc.unique_source_frames(n, 16, 49, 24, offset=o)
        vals = [int(seg[i, 0, 0, 0].item()) for i in u]
        self.assertEqual(vals, list(range(vals[0], vals[0] + len(vals))))
        self.assertEqual(vals[0], val(0))
        lerp = lambda a, b, t: a + (b - a) * t  # noqa: E731
        out, _ = fc.retime_segment(lerp, seg, 16, 49, True, n, 24, offset=o)
        want = [min((j + o) * 16 / 24, vals[-1]) for j in range(n)]
        got = [out[j, 0, 0, 0].item() for j in range(n)]
        for g, w in zip(got, want):
            self.assertAlmostEqual(g, w, delta=0.021)  # retime_plan's snap
        self.assertEqual(fc.unique_source_frames(74, 16, 49), fc.unique_source_frames(74, 16, 49, 24, 0))


class Speed(unittest.TestCase):
    def test_81_frames_at_16fps_play_5_06_s(self):
        """81 / 16 = 5.0625 s. Assembly cuts round(5.0625 * 24) = 122 film frames (121.5 rounds up: the 24 fps
        grid can't hold it exactly); the finisher keeps every source frame and the frame count, both paths."""
        n_film = 122
        u = fc.unique_source_frames(n_film, 16, 81)
        self.assertEqual(len(u), 81)
        self.assertEqual(len(fc.retime_plan(81, 16, n_film)), n_film)
        bp = fc.blend_plan(81, 16, n_film)
        self.assertEqual(len(bp), n_film)
        # the last source frame is reached at the end, not before: no speed-up, no slow-down
        last = [i0 + t for pair in bp for i0, _, t in pair]
        self.assertEqual(last[240], 80.0)  # 48 fps frame 240 = source 80 (240 / 3), the clip's last frame
        self.assertTrue(all(x <= 80 for x in last))  # frames 241-243 hold it (the half frame of rounding)
        dur = len(bp) / 24
        print(f"\n[speed] 81 frames @ 16 fps -> {len(bp)} frames @ 24 fps = {dur:.4f} s (source 5.0625 s)")
        self.assertLess(abs(dur - 81 / 16), 0.5 / 24 + 1e-9)


class Grain(unittest.TestCase):
    def test_seeded_luma_only_and_subtle(self):
        f = torch.full((2, 3, 32, 32), 128, dtype=torch.uint8)
        a = fc.add_grain(f, 0.02, "cpu", seed=7)
        b = fc.add_grain(f, 0.02, "cpu", seed=7)
        self.assertTrue(torch.equal(a, b))  # deterministic
        self.assertTrue(torch.equal(a[:, 0], a[:, 1]) and torch.equal(a[:, 1], a[:, 2]))  # no colour noise
        self.assertLess((a.float() - 128).std().item(), 8)
        self.assertGreater((a.float() - 128).std().item(), 1)
        self.assertFalse(torch.equal(a[0], a[1]))  # changes every frame
        self.assertTrue(torch.equal(fc.add_grain(f, 0, "cpu"), f))


class GradeV3(unittest.TestCase):
    """GRADE_V3: black point kept, contrast kept, no global teal, a different look per place."""

    def grey(self, lut, v):
        n = lut.shape[0]
        i = round(v * (n - 1))
        return lut[i, i, i]

    def test_black_stays_black_and_white_is_not_clipped_in_every_look(self):
        for look in fc.PLACE_LOOKS:
            lut = fc.build_lut_v3(look)
            self.assertTrue(np.allclose(lut[0, 0, 0], 0, atol=1e-6), look)
            self.assertGreater(float(lut[-1, -1, -1].mean()), 0.95, look)
        # v2 lifted the blacks (the milky look); v3 must not
        self.assertGreater(float(fc.build_lut(33)[0, 0, 0].mean()), 0.01)

    def test_contrast_is_preserved(self):
        lut = fc.build_lut_v3("neutral")
        lo, hi = float(self.grey(lut, 0.25).mean()), float(self.grey(lut, 0.75).mean())
        self.assertGreaterEqual(hi - lo, 0.5 * 0.98)  # the quarter-to-three-quarter spread is kept (or grows)
        self.assertLess(float(self.grey(lut, 0.125).mean()), 0.125)  # low shadows are not lifted
        v2 = fc.build_lut(33)
        self.assertGreater(hi - lo, float(self.grey(v2, 0.75).mean() - self.grey(v2, 0.25).mean()) - 1e-6)

    def test_neutral_has_no_teal_cast(self):
        lut = fc.build_lut_v3("neutral")
        for v in (0.06, 0.15, 0.3, 0.5, 0.8):
            r, g, b = self.grey(lut, v)
            self.assertAlmostEqual(float(r), float(b), places=5)
            self.assertAlmostEqual(float(g), float(b), places=5)

    def test_each_place_gets_its_own_look_and_blacks_stay_neutral(self):
        golden, dusk = fc.build_lut_v3("golden"), fc.build_lut_v3("blue_dusk")
        r, _, b = self.grey(golden, 0.5)
        self.assertGreater(float(r - b), 0.03)
        r, _, b = self.grey(dusk, 0.5)
        self.assertGreater(float(b - r), 0.03)
        for lut in (golden, dusk, fc.build_lut_v3("neon_night")):
            r, g, b = self.grey(lut, 1 / 32)
            self.assertLess(float(max(r, g, b) - min(r, g, b)), 0.004)  # near-black is not tinted
        self.assertTrue(np.allclose(fc.build_lut_v3("nonsense"), fc.build_lut_v3("neutral")))

    def test_segments_map_to_frame_ranges(self):
        segs = [{"frames": 10, "look": "golden"}, {"frames": 5, "look": "blue_dusk"}, {"frames": 3}]
        self.assertEqual(fc.segment_looks(segs, 18), [(0, 10, "golden"), (10, 15, "blue_dusk"), (15, 18, "neutral")])
        self.assertEqual(fc.segment_looks(segs, 20), [(0, 20, "neutral")])  # mismatch: one neutral range
        self.assertEqual(fc.segment_looks(None, 7), [(0, 7, "neutral")])

    def test_apply_grade_v3_grades_each_segment_with_its_look(self):
        frames = torch.full((4, 3, 2, 2), 128, dtype=torch.uint8)
        out = fc.apply_grade_v3(frames, [{"frames": 2, "look": "golden"}, {"frames": 2, "look": "blue_dusk"}], torch.device("cpu"))
        self.assertGreater(int(out[0, 0, 0, 0]), int(out[0, 2, 0, 0]))  # warm: red > blue
        self.assertGreater(int(out[3, 2, 0, 0]), int(out[3, 0, 0, 0]))  # cool: blue > red


if __name__ == "__main__":
    unittest.main()
