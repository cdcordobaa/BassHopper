"""Benchmark the auto-tab makers on synthesized songs whose bass line is known exactly.

Each case renders a bass line (plucked string, clean or distorted), drums, and a little guitar
bleed into the bass stem (as stem separation leaves behind), at a steady or drifting tempo.
Both transcribers run on it and are scored with mir_eval: a note counts when it starts within
50 ms of the real one with the same pitch ("exact"), or the same note name in any octave ("name").

    uv run --extra autotab python scripts/bench_autotab.py [--keep DIR]
"""

from __future__ import annotations

import argparse
import functools
import json
import sys
import tempfile
from pathlib import Path

import mir_eval
import numpy as np
import soundfile as sf

from basshopper_helper import bassline, transcribe

SR = 44100
E1 = 28


def pluck(midi: int, dur: float, drive: float) -> np.ndarray:
    return _pluck(midi, round(dur, 3), drive).copy()


@functools.cache
def _pluck(midi: int, dur: float, drive: float) -> np.ndarray:
    """Karplus-Strong bass pluck, optionally through a soft-clipping drive."""
    f = 440 * 2 ** ((midi - 69) / 12)
    n = int(dur * SR)
    period = SR / f
    p = int(period)
    frac = period - p
    rng = np.random.default_rng(midi * 7919 + n)
    buf = list(rng.uniform(-1, 1, p) * np.hanning(p) * 2)
    out = np.empty(n, np.float32)
    damp = 0.996
    for i in range(n):
        a = buf[i % p]
        b = buf[(i + 1) % p]
        v = damp * ((1 - frac) * a + frac * b) * 0.5 + damp * 0.5 * a
        out[i] = a
        buf[i % p] = v
    env = np.minimum(1, np.linspace(0, 30, n)) * np.exp(-np.linspace(0, dur * 1.2, n))
    out *= env
    if drive:
        out = np.tanh(out * drive) / np.tanh(drive)
    tail = min(n, int(0.01 * SR))
    out[-tail:] *= np.linspace(1, 0, tail)
    return out


def drum(kind: str) -> np.ndarray:
    n = int(0.25 * SR)
    t = np.arange(n) / SR
    rng = np.random.default_rng(len(kind))
    if kind == 'kick':
        return (np.sin(2 * np.pi * (50 + 80 * np.exp(-t * 30)) * t) * np.exp(-t * 18)).astype(np.float32)
    if kind == 'snare':
        return (rng.uniform(-1, 1, n) * np.exp(-t * 25) * 0.6).astype(np.float32)
    return (rng.uniform(-1, 1, n) * np.exp(-t * 80) * 0.25).astype(np.float32)


def beat_times(n_beats: int, bpm: float, drift: float) -> np.ndarray:
    """Beat times with the tempo moving linearly by `drift` (0.03 = ends 3% faster)."""
    t, out = 0.5, []
    for i in range(n_beats + 1):
        out.append(t)
        t += 60 / (bpm * (1 + drift * i / n_beats))
    return np.array(out)


def at(beats: np.ndarray, b: float) -> float:
    i = min(int(b), len(beats) - 2)
    return beats[i] + (b - i) * (beats[i + 1] - beats[i])


def render(line: list[tuple[float, float, int]], bars: int, bpm: float, drift: float, drive: float, bleed: float):
    """line: (beat, dur, midi) for one bar-group, repeated to fill `bars` bars of 4/4."""
    group = int(np.ceil(max(b + d for b, d, _ in line) / 4)) * 4
    reps = bars * 4 // group
    beats = beat_times(bars * 4 + 4, bpm, drift)
    total = int((beats[-1] + 1) * SR)
    bass = np.zeros(total, np.float32)
    drums = np.zeros(total, np.float32)
    guitar = np.zeros(total, np.float32)
    truth = []
    for r in range(reps):
        for b, d, m in line:
            s, e = at(beats, r * group + b), at(beats, r * group + b + d)
            note = pluck(m, e - s, drive)
            i = int(s * SR)
            bass[i : i + len(note)] += note[: total - i]
            truth.append((s, e, m))
            # Guitar: a distorted power chord an octave up on each bass note, a little of it bleeding into the bass stem.
            k = np.arange(len(note)) / SR
            g = sum(np.sign(np.sin(2 * np.pi * 440 * 2 ** ((m + 12 + iv - 69) / 12) * k)) for iv in (0, 7, 12)) / 3
            guitar[i : i + len(note)] += (g * 0.3 * np.exp(-k * 2)).astype(np.float32)[: total - i]
    for k in range(bars * 4):
        i = int(beats[k] * SR)
        for kind in (['kick'] if k % 2 == 0 else ['snare']) + ['hat']:
            h = drum(kind)
            drums[i : i + len(h)] += h[: total - i]
    stem = bass + bleed * guitar
    full = bass + drums * 0.8 + guitar * 0.6
    return stem, drums, full, truth


def chart_notes(chart: dict, offset: float) -> list[tuple[float, float, int]]:
    """Chart notes back to (start s, end s, midi) through its tempo map."""
    tmap = chart.get('tempoMap') or [{'beat': 0, 'bpm': chart['bpm']}]

    def sec(beat: float) -> float:
        t, prev = 0.0, tmap[0]
        for p in tmap[1:]:
            if p['beat'] >= beat:
                break
            t += (p['beat'] - prev['beat']) * 60 / prev['bpm']
            prev = p
        return offset + t + (beat - prev['beat']) * 60 / prev['bpm']

    return [(sec(n['t']), sec(n['t'] + n['dur']), transcribe.OPEN_MIDI[n['string']] + n['fret']) for n in chart['notes']]


def score(truth, est) -> dict:
    est = [n for n in est if n[0] >= 0]  # the scorer can't take times before the audio starts
    if not est:
        return {'exact': 0.0, 'name': 0.0}
    ri = np.array([[s, e] for s, e, _ in truth])
    ei = np.array([[s, max(e, s + 0.01)] for s, e, _ in est])

    def f(fold: bool) -> float:
        rp = np.array([440 * 2 ** ((((m % 12 + 48) if fold else m) - 69) / 12) for *_, m in truth])
        ep = np.array([440 * 2 ** ((((m % 12 + 48) if fold else m) - 69) / 12) for *_, m in est])
        return mir_eval.transcription.precision_recall_f1_overlap(ri, rp, ei, ep, onset_tolerance=0.05, offset_ratio=None)[2]

    return {'exact': round(f(False), 3), 'name': round(f(True), 3)}


E, F, G, A, C, D = 28, 29, 31, 33, 36, 38
CASES = {
    'eighth chug (metal)': [(i * 0.5, 0.45, m) for i, m in enumerate([E] * 6 + [G, G] + [A] * 6 + [C, D])],
    'gallop': [(b + o, d, m) for b, m in zip(range(8), [E, E, E, E, F, F, G, G], strict=True) for o, d in ((0, 0.45), (0.5, 0.22), (0.75, 0.22))],
    'octave disco': [(i * 0.5, 0.4, A + 12 * (i % 2)) for i in range(16)],
    'syncopated funk': [(0, 0.5, E), (0.75, 0.25, E), (1.5, 0.25, G), (2, 0.5, A), (3.25, 0.25, A + 12), (3.5, 0.5, G),
                        (4, 0.5, E), (4.75, 0.25, E + 12), (5.5, 0.5, D + 12), (6.5, 0.25, C), (7, 1, A)],
    'walking quarters': [(i, 0.9, m) for i, m in enumerate([A, C + 12, D + 12, 40, 45, 43, 42, 40])],
}
VARIANTS = {
    'clean, steady': dict(bpm=120, drift=0.0, drive=0.0, bleed=0.05),
    'distorted, drifting tempo': dict(bpm=132, drift=0.03, drive=6.0, bleed=0.15),
}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--keep', type=Path, help='keep the rendered audio here')
    args = ap.parse_args()
    if not bassline.available():
        print('the autotab extra is not installed', file=sys.stderr)
        return 1
    rows = []
    with tempfile.TemporaryDirectory() as tmp:
        root = args.keep or Path(tmp)
        root.mkdir(parents=True, exist_ok=True)
        for vname, v in VARIANTS.items():
            for cname, line in CASES.items():
                d = root / f'{vname}-{cname}'.replace(' ', '_').replace(',', '')
                d.mkdir(exist_ok=True)
                stem, drums, full, truth = render(line, 16, **v)
                for name, a in (('bass', stem), ('drums', drums), ('full', full)):
                    sf.write(d / f'{name}.wav', a / max(1e-9, np.abs(a).max()) * 0.9, SR)
                old, old_off = transcribe.transcribe(d / 'bass.wav', d / 'drums.wav')
                new, new_off = bassline.transcribe(d / 'bass.wav', d / 'full.wav', d / 'drums.wav')
                r = {'case': cname, 'variant': vname, 'old': score(truth, chart_notes(old, old_off)), 'new': score(truth, chart_notes(new, new_off))}
                r['grid'] = new['stats']['grid']
                rows.append(r)
                print(json.dumps(r), flush=True)
    for k in ('exact', 'name'):
        o = np.mean([r['old'][k] for r in rows])
        n = np.mean([r['new'][k] for r in rows])
        print(f'mean F1 ({k}): old {o:.3f}  new {n:.3f}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
