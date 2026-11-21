"""Checks for modal/finish_core.py (CPU, no weights, no Modal): python3 -m unittest modal/test_finish_core.py
Needs torch + numpy locally; it is not part of `pnpm test`."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))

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


if __name__ == "__main__":
    unittest.main()
