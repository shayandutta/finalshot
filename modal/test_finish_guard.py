"""Static check: the finish app runs on the budget guard (CLAUDE.md: every Modal GPU app on modal/guard.py).
No Modal call: cd modal && ../.venv-modal/bin/python -m unittest test_finish_guard
Red before 2026-11-22 (Finisher had gpu= + its own kwargs, no Metered, no /usage)."""
import ast
import os
import unittest

SRC = open(os.path.join(os.path.dirname(__file__), "frameloop_finish.py")).read()
TREE = ast.parse(SRC)


def cls(name):
    return next(n for n in TREE.body if isinstance(n, ast.ClassDef) and n.name == name)


class FinishOnGuard(unittest.TestCase):
    def test_finisher_is_metered(self):
        self.assertIn("Metered", [b.id for b in cls("Finisher").bases if isinstance(b, ast.Name)])

    def test_gpu_settings_come_from_gpu_kwargs(self):
        deco = next(d for d in cls("Finisher").decorator_list if isinstance(d, ast.Call))
        self.assertTrue(any(k.arg is None and isinstance(k.value, ast.Call) and getattr(k.value.func, "id", "") == "gpu_kwargs" for k in deco.keywords),
                        "Finisher must take gpu/timeout/retries=0/startup_timeout from gpu_kwargs(...)")
        self.assertNotIn("gpu", [k.arg for k in deco.keywords], "no bare gpu= outside gpu_kwargs")

    def test_load_is_guarded_and_calls_check_ready(self):
        body = ast.get_source_segment(SRC, cls("Finisher"))
        self.assertIn("self.guarded_load(", body)
        self.assertIn("self.mark_stopped()", body)
        self.assertIn("self.ready()", body)

    def test_usage_endpoint_and_selftest_exist(self):
        self.assertIn('@web.get("/usage")', SRC)
        self.assertTrue(any(isinstance(n, ast.FunctionDef) and n.name == "guard_selftest" for n in TREE.body))

    def test_guard_shipped_in_the_image(self):
        self.assertIn('.add_local_python_source("guard")', SRC)


if __name__ == "__main__":
    unittest.main()
