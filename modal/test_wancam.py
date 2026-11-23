"""No Modal call: cd modal && ../.venv-modal/bin/python -m unittest test_wancam
The camera-control film app runs on the budget guard and maps only the WAN_CAM presets that have a pose file."""
import ast
import os
import unittest

import frameloop_wancam as fw

SRC = open(os.path.join(os.path.dirname(__file__), "frameloop_wancam.py")).read()
TREE = ast.parse(SRC)


class WanCamOnGuard(unittest.TestCase):
    def test_class_is_metered_with_gpu_kwargs(self):
        cls = next(n for n in TREE.body if isinstance(n, ast.ClassDef) and n.name == "WanCam")
        self.assertIn("Metered", [b.id for b in cls.bases if isinstance(b, ast.Name)])
        deco = ast.unparse(cls.decorator_list[0])
        self.assertIn("gpu_kwargs(", deco)
        self.assertIn("test=False", deco)
        self.assertIn("max_containers=1", deco)

    def test_api_has_usage_submit_result_cancel(self):
        for route in ('"/submit"', '"/usage"', '"/result/{call_id}"', '"/cancel/{call_id}"'):
            self.assertIn(route, SRC)
        self.assertIn("requires_proxy_auth=True", SRC)


class Helpers(unittest.TestCase):
    def test_moves_are_the_wan_cam_presets(self):
        self.assertEqual(sorted(fw.MOVES), sorted(["push_in", "pull_out", "pan_left", "pan_right", "tilt_up", "tilt_down", "crane_up", "crane_down"]))
        self.assertNotIn("static", fw.MOVES)

    def test_size(self):
        self.assertEqual(fw.clip_size(832, 480), (832, 480))
        self.assertEqual(fw.clip_size(1280, 720), (1280, 720))
        w, h = fw.clip_size(1920, 1080)
        self.assertLessEqual(w * h, 1280 * 720)
        self.assertEqual((w % 16, h % 16), (0, 0))
        self.assertEqual(fw.clip_size(0, 0), (832, 480))

    def test_frames(self):
        self.assertEqual(fw.clip_frames(3), 49)
        self.assertEqual(fw.clip_frames(5), 81)
        self.assertEqual(fw.clip_frames(9), 81)
        self.assertEqual(fw.clip_frames(0.2), 17)

    def test_png(self):
        self.assertTrue(fw._test_png(32, 16).startswith(b"\x89PNG"))


if __name__ == "__main__":
    unittest.main()
