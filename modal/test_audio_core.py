"""Checks for modal/audio_core.py (CPU, numpy + ffmpeg, no Modal): python3 -m unittest modal/test_audio_core.py
Not part of `pnpm test`."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))

import numpy as np  # noqa: E402

import audio_core as ac  # noqa: E402


def click_track(bpm: float, sec: float, offset: float, accent_every: int = 4, sr: int = ac.SR) -> np.ndarray:
    """Short noise bursts on every beat (louder on every 4th = the downbeat) over a quiet pad."""
    rng = np.random.default_rng(7)
    y = 0.02 * np.sin(2 * np.pi * 220 * np.arange(int(sec * sr)) / sr)
    period = 60.0 / bpm
    k = 0
    t = offset
    while t < sec - 0.05:
        i = int(t * sr)
        n = int(0.03 * sr)
        amp = 0.9 if k % accent_every == 0 else 0.35
        y[i:i + n] += amp * rng.standard_normal(n) * np.exp(-np.arange(n) / (0.006 * sr))
        t += period
        k += 1
    return y.astype(np.float32)


class Beats(unittest.TestCase):
    def test_beats_on_a_click_track(self):
        y = click_track(100, 12.0, 0.37)
        r = ac.track_beats(y, 100)
        self.assertAlmostEqual(r["bpm"], 100, delta=1.5)
        want = np.arange(0.37, 11.95, 0.6)
        got = np.array(r["beats"])
        # every true beat has a tracked beat within 30 ms
        self.assertTrue(all(np.min(np.abs(got - w)) < 0.03 for w in want), (got[:5], want[:5]))

    def test_downbeats_follow_the_accent(self):
        y = click_track(120, 12.0, 0.25)
        r = ac.track_beats(y, 120)
        self.assertGreaterEqual(len(r["downbeats"]), 5)
        self.assertLess(abs(r["downbeats"][0] - 0.25), 0.03)
        self.assertAlmostEqual(r["downbeats"][1] - r["downbeats"][0], 2.0, delta=0.05)

    def test_tempo_refined_within_band(self):
        y = click_track(104, 10.0, 0.1)
        r = ac.track_beats(y, 100)  # asked for 100, the music came out at 104
        self.assertAlmostEqual(r["bpm"], 104, delta=1.5)


if __name__ == "__main__":
    unittest.main()
