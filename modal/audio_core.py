"""
Part 5 sound, the pure half of modal/frameloop_audio.py (numpy only, no model, no Modal): beats and downbeats of the
generated music bed (the caption and tempo come from the worker: apps/worker/src/assembly/sound.ts).

Beats: we ASK ACE-Step for a tempo (bpm), so the beat period is known up front. The tracker only refines the tempo
inside +-4 % and finds the phase: an onset-strength envelope (positive spectral flux, 512-sample hop at 22.05 kHz),
then the comb (beat grid) with the most onset energy wins. Downbeats: of the 4 possible bar phases (4/4), the one
whose beats carry the most onset energy. No librosa (ISC licence, would be fine) so the container has one less
dependency; NOT MEASURED against a hand-labelled beat track.
"""
from __future__ import annotations

import subprocess

import numpy as np

SR = 22050
HOP = 512
FRAME = 1024


def decode_mono(path: str, sr: int = SR) -> np.ndarray:
    """Any audio file -> mono float32 at `sr` (ffmpeg)."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32).copy()


def onset_envelope(y: np.ndarray, sr: int = SR, hop: int = HOP, frame: int = FRAME) -> np.ndarray:
    """Positive spectral flux on a log-magnitude spectrum, one value per hop, normalised to max 1."""
    if len(y) < frame:
        y = np.pad(y, (0, frame - len(y)))
    n = 1 + (len(y) - frame) // hop
    idx = np.arange(frame)[None, :] + hop * np.arange(n)[:, None]
    win = np.hanning(frame).astype(np.float32)
    mag = np.log1p(10.0 * np.abs(np.fft.rfft(y[idx] * win, axis=1)))
    flux = np.maximum(0.0, np.diff(mag, axis=0)).sum(axis=1)
    env = np.concatenate([[0.0], flux])
    env = env - np.convolve(env, np.ones(16) / 16, mode="same")  # local mean removed: sustained notes don't count
    env = np.maximum(env, 0.0)
    m = env.max()
    return env / m if m > 0 else env


def _comb_score(env: np.ndarray, period: float, phase: float) -> float:
    pos = np.arange(phase, len(env) - 1, period)
    if len(pos) == 0:
        return 0.0
    i = np.round(pos).astype(int)
    # a beat landing a frame early/late still counts
    return float(np.maximum(env[i], np.maximum(env[np.maximum(i - 1, 0)], env[np.minimum(i + 1, len(env) - 1)]) * 0.5).mean())


def track_beats(y: np.ndarray, bpm: float, sr: int = SR, hop: int = HOP, beats_per_bar: int = 4) -> dict:
    """Beat and downbeat times (s) of `y`, given the tempo it was asked for. Returns {bpm, beats, downbeats, confidence}."""
    env = onset_envelope(y, sr, hop)
    fps = sr / hop
    best = (-1.0, 0.0, 0.0)
    for b in np.linspace(bpm * 0.96, bpm * 1.04, 17):
        period = fps * 60.0 / b
        for phase in np.arange(0.0, period, 0.5):
            s = _comb_score(env, period, phase)
            if s > best[0]:
                best = (s, b, phase)
    score, b, phase = best
    period = fps * 60.0 / b
    dur = len(y) / sr
    centre = FRAME / 2 / sr  # envelope frame i covers samples i*hop .. i*hop+FRAME: its time is the window centre
    beats = [round(float(t), 4) for t in (np.arange(phase, len(env), period) / fps + centre) if t < dur]
    # downbeat: the bar phase whose beats carry the most onset energy
    strength = [env[min(len(env) - 1, int(round((t - centre) * fps)))] for t in beats]
    bar = max(range(beats_per_bar), key=lambda k: sum(strength[k::beats_per_bar]) / max(1, len(strength[k::beats_per_bar])))
    contrast = float(np.mean(env)) or 1e-9
    return {"bpm": round(float(b), 2), "beats": beats, "downbeats": beats[bar::beats_per_bar], "confidence": round(score / contrast, 2)}
