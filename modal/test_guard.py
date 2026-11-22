"""Checks for guard.py's pure parts (no Modal call): cd modal && ../.venv-modal/bin/python -m unittest test_guard
Needs the `modal` package importable (guard.py imports it), e.g. .venv-modal/bin/python. Not part of `pnpm test`."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))

import guard  # noqa: E402

NOW = 1_000_000.0


def row(state, last_ago, start_ago=600.0):
    return {"state": state, "start": NOW - start_ago, "last": NOW - last_ago}


class CountRunning(unittest.TestCase):
    def test_fresh_ready_and_starting_count(self):
        self.assertEqual(guard.count_running([row("ready", 2), row("starting", 9)], now=NOW), 2)

    def test_stopped_never_counts_even_if_fresh(self):
        self.assertEqual(guard.count_running([row("stopped", 1)], now=NOW), 0)

    def test_failed_and_disabled_never_count(self):
        self.assertEqual(guard.count_running([row("failed", 1), row("disabled", 1)], now=NOW), 0)

    def test_stale_ready_does_not_count(self):
        # killed without its exit hook: state stays "ready" but the heartbeat stopped
        self.assertEqual(guard.count_running([row("ready", 16)], now=NOW), 0)
        self.assertEqual(guard.count_running([row("ready", 15)], now=NOW), 1)

    def test_missing_last_falls_back_to_start(self):
        self.assertEqual(guard.count_running([{"state": "starting", "start": NOW - 3}], now=NOW), 1)
        self.assertEqual(guard.count_running([{"state": "starting", "start": NOW - 300}], now=NOW), 0)

    def test_custom_window(self):
        self.assertEqual(guard.count_running([row("ready", 40)], now=NOW, fresh_s=60), 1)


class MarkStopped(unittest.TestCase):
    def test_marks_stopped_and_stops_beats(self):
        marks = []

        class Fake(guard.Metered):
            def _mark(self, state):
                marks.append(state)

        f = Fake()
        f.mark_stopped()  # before any load: no key, nothing written
        self.assertEqual(marks, [])
        f._key = "x:1"
        f.mark_stopped()
        self.assertEqual(marks, ["stopped"])
        self.assertTrue(f._stopped)


if __name__ == "__main__":
    unittest.main()
