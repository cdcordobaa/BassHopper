"""Auto-tab, second generation: a bass line from a song's bass stem, placed on the song's real beats.

  1. beats       Beat This! on the full mix: every beat and downbeat, so tempo drift and tempo changes
                 are followed (one fixed tempo drifts out of time over a few minutes)
  2. notes       Basic Pitch (ONNX) on the bass stem: note starts, ends and pitches from a model,
                 not a single autocorrelation per pluck
  3. one voice   distortion makes the model hear octaves and fifths on top of each note: keep the
                 fundamental, drop the overtones
  4. re-plucks   fast repeated notes (chugs) blur into one long note for the model; our own onset
                 detector splits them, and adds notes the model missed (pitched by McLeod NSDF)
  5. range       notes under a 4-string's low E are raised an octave (counted), never dropped
  6. grid        starts and ends snapped to 16ths of the real beats; the tempo map follows the bars
  7. repeats     bars that are the same riff vote slot by slot, so one clean consensus fixes
                 scattered mistakes in the copies
  8. fingering   the same cheapest-path fingering as the first auto-tab

Needs the optional `autotab` extra (basic-pitch, onnxruntime, beat-this). `available()` says whether
it can run; the first-generation `transcribe` is the fallback.
"""

from __future__ import annotations

import importlib.util
from collections import Counter
from dataclasses import dataclass

import numpy as np

from . import arrange
from . import transcribe as T

GRID = 0.25  # beats: 16ths
OPEN_LOW, TOP = T.OPEN_MIDI[0], T.OPEN_MIDI[-1] + 17  # E1 .. C4: what a bass line uses on 4 strings
SAME_START = 0.06  # s: notes starting this close together are one pluck
OVERTONE_LAG = 0.09  # s: a much higher note this soon after a pluck is its overtone
MIN_BPM, MAX_BPM = 60, 180
REPLUCK_RISE = 1.4
SILENCE_DB = 20  # a note needs the bass stem within this many dB of its loud playing
FUND_DB = 15  # a note's fundamental counts as sounding within this many dB of its loudest octave  # a held note is split only where the bass gets this much louder
SIMILAR_BARS = 0.6  # Jaccard similarity for two bars to count as the same riff
VOTE_SHARE = 0.6  # a slot is overruled only by this share of the riff's copies


def available() -> bool:
    return all(importlib.util.find_spec(m) is not None for m in ('basic_pitch', 'onnxruntime', 'beat_this'))


@dataclass
class Note:
    start: float
    end: float
    midi: int
    amp: float


# ---------------------------------------------------------------- beats


def detect_beats(full_path) -> tuple[np.ndarray, np.ndarray]:
    """(beat times, downbeat times) in seconds, from Beat This! (CPU, no DBN)."""
    from beat_this.inference import File2Beats

    f2b = File2Beats(checkpoint_path='final0', device='cpu', dbn=False)
    beats, downs = f2b(str(full_path))
    return np.asarray(beats, float), np.asarray(downs, float)


def regular_beats(beats: np.ndarray, downs: np.ndarray, duration: float, per_bar: int = 4) -> tuple[np.ndarray, int]:
    """Cleans a beat track into one steady pulse; returns (beats, index of the first downbeat).

    Trackers sometimes count eighths in busy passages (double time) or skip beats in sparse ones.
    Beats far closer than the local pulse are thinned, gaps of about two beats are filled, and the
    grid is extended back to the start of the song so pickups have a place.
    """
    b = np.asarray(beats, float)
    if len(b) < 8:
        raise ValueError('Could not find a steady beat in this song')
    ibi = np.diff(b)
    pulse = float(np.median(ibi))
    # Count it the way a bass player would: between 60 and 180 BPM (trackers sometimes lock onto
    # eighths or half notes).
    while 60 / pulse > MAX_BPM:
        pulse *= 2
    while 60 / pulse < MIN_BPM:
        pulse /= 2
    out = [b[0]]
    for t in b[1:]:
        last = out[-1]
        gap = t - last
        if gap < 0.7 * pulse:
            continue  # a beat between beats (double time): drop
        n = int(round(gap / pulse))
        if n >= 2 and abs(gap / n - pulse) < 0.25 * pulse:
            out.extend(last + gap * k / n for k in range(1, n))  # skipped beats: fill evenly
        out.append(t)
    b = np.array(out)
    # Extend the grid at the local pulse back to 0 s and on to the end of the audio.
    first = float(np.median(np.diff(b[: min(len(b), 9)])))
    head = []
    t = b[0] - first
    while t >= 0:
        head.append(t)
        t -= first
    last = float(np.median(np.diff(b[-9:])))
    tail = list(np.arange(b[-1] + last, duration + last, last))
    b = np.concatenate([head[::-1], b, tail])
    # Downbeat phase: which beat (mod per_bar) the tracker's downbeats fall on most.
    votes = Counter()
    for d in downs:
        i = int(np.argmin(np.abs(b - d)))
        if abs(b[i] - d) < 0.25 * pulse:
            votes[i % per_bar] += 1
    phase = votes.most_common(1)[0][0] if votes else 0
    return b, phase


def steady_grid(x: np.ndarray, drums_path, duration: float, per_bar: int) -> tuple[np.ndarray, int]:
    """The first auto-tab's grid: one tempo for the whole song, found from the bass's own plucks."""
    env = T.onset_strength(x)
    on = T.pick_onsets(env)
    period, per_bar = T.estimate_beat(env, on, None)
    hop_s = T.HOP / T.SR
    drums = None
    if drums_path is not None:
        denv = T.onset_strength(T.load_mono(drums_path))
        don = T.pick_onsets(denv)
        drums = (don * hop_s, denv[don])
    offset = T.find_downbeat(on * hop_s, env[on], period, per_bar, drums)
    k0 = int(np.floor(offset / period))
    b = offset - k0 * period + period * np.arange(int(duration / period) + 2)
    return b, k0 % per_bar


def grid_fit(b: np.ndarray, times: list[float]) -> float:
    """How badly the notes sit on grid `b`: mean distance to the nearest 16th plus to the nearest 8th.

    Lower is better. The 8th term breaks a real ambiguity: a grid slid by one 16th fits the 16ths
    just as well, but puts the whole bass line on the "e" and "a" of every beat. Bass lines lean
    on beats and 8ths, so the grid that puts more notes there is the right one.
    """
    if not times:
        return 1.0
    beats = [to_beats(t, b) for t in times]
    d16 = np.mean([abs(v * 4 - round(v * 4)) for v in beats])
    d8 = np.mean([abs(v * 2 - round(v * 2)) for v in beats])
    return float(d16 + d8)


def align(b: np.ndarray, times: list[float]) -> tuple[np.ndarray, float]:
    """Slides grid `b` up to ±120 ms to where the notes fit it best; returns (grid, fit).

    The beat tracker marks drum hits and the note model marks pitched sound, which arrives a few
    tens of milliseconds later; this takes up that constant gap.
    """
    best = min((grid_fit(b + s, times), s) for s in np.arange(-0.12, 0.1201, 0.005))
    return b + best[1], best[0]


def to_beats(t: float, b: np.ndarray) -> float:
    """Seconds to a fractional beat index on the grid `b` (extrapolated past both ends)."""
    if t <= b[0]:
        return (t - b[0]) / (b[1] - b[0])
    if t >= b[-1]:
        return len(b) - 1 + (t - b[-1]) / (b[-1] - b[-2])
    i = int(np.searchsorted(b, t)) - 1
    return i + (t - b[i]) / (b[i + 1] - b[i])


def tempo_map(b: np.ndarray, start: int, per_bar: int) -> list[dict]:
    """One tempo point per bar: exact at every downbeat, steady inside the bar."""
    pts: list[dict] = []
    for k in range(start, len(b) - per_bar, per_bar):
        bpm = round(float(60 * per_bar / (b[k + per_bar] - b[k])), 3)
        if not pts or abs(pts[-1]['bpm'] - bpm) > 1e-3:
            pts.append({'beat': k - start, 'bpm': bpm})
    return pts or [{'beat': 0, 'bpm': round(60 / float(np.median(np.diff(b))), 3)}]


# ---------------------------------------------------------------- notes


def model_notes(bass_path) -> list[Note]:
    """Basic Pitch's notes for the bass stem (ONNX runtime, CPU)."""
    from basic_pitch import FilenameSuffix, build_icassp_2022_model_path, inference

    model = inference.Model(build_icassp_2022_model_path(FilenameSuffix.onnx))
    _, _, events = inference.predict(
        str(bass_path), model, minimum_frequency=30, maximum_frequency=500,
        onset_threshold=0.5, frame_threshold=0.3, minimum_note_length=50,
    )
    return sorted((Note(float(s), float(e), int(m), float(a)) for s, e, m, a, *_ in events), key=lambda n: n.start)


def one_voice(notes: list[Note]) -> list[Note]:
    """Keeps the bass note itself where the model also heard its overtones.

    Notes starting together are one pluck: the lowest strong one is the note (distortion adds an
    octave and a twelfth on top, rarely anything under). A note that starts while a lower note is
    ringing an octave, twelfth or two octaves under it is that note's overtone, and goes too.
    """
    groups: list[list[Note]] = []
    for n in notes:
        if groups and n.start - groups[-1][0].start < SAME_START:
            groups[-1].append(n)
        else:
            groups.append([n])
    picked: list[Note] = []
    for g in groups:
        top = max(n.amp for n in g)
        root = min((n for n in g if n.amp >= 0.5 * top), key=lambda n: n.midi)
        picked.append(Note(min(n.start for n in g), max(n.end for n in g if n.midi == root.midi), root.midi, top))
    # Weak stray notes (the model's guesses between real plucks) go.
    floor = 0.35 * float(np.median([n.amp for n in picked])) if picked else 0.0
    out: list[Note] = []
    for n in picked:
        if n.amp < floor:
            continue
        # An octave or more above a note plucked a moment earlier: that note's overtone.
        # (Real octave jumps come a 16th or more later; at 160 BPM that's 94 ms.)
        if any(n.midi - p.midi >= 12 and n.start - p.start < OVERTONE_LAG for p in out[-3:]):
            continue
        out.append(n)
    # One voice: a new note ends the previous one.
    for a, b in zip(out, out[1:], strict=False):
        a.end = min(a.end, b.start)
    return [n for n in out if n.end - n.start > 0.03]


def add_replucks(notes: list[Note], x: np.ndarray) -> tuple[list[Note], int]:
    """Splits held notes where the onset detector hears a new pluck; adds clear notes the model missed."""
    env = T.onset_strength(x)
    hop_s = T.HOP / T.SR
    onsets = T.pick_onsets(env) * hop_s
    win = int(0.03 * T.SR)

    def rises(t: float) -> bool:
        # A real pluck makes the bass itself louder; drum or guitar bleed barely moves it.
        i = int(t * T.SR)
        if i - win < 0 or i + win > len(x):
            return False
        before = float(np.sqrt(np.mean(x[i - win : i] ** 2)))
        after = float(np.sqrt(np.mean(x[i : i + win] ** 2)))
        return after > REPLUCK_RISE * max(before, 1e-6)

    starts = np.array([n.start for n in notes]) if notes else np.zeros(0)
    out = list(notes)
    added = 0
    for t in onsets:
        if len(starts) and np.min(np.abs(starts - t)) < SAME_START:
            continue
        if not rises(t):
            continue
        holder = next((n for n in out if n.start + 0.08 < t < n.end - 0.05), None)
        if holder is not None:
            out.append(Note(t, holder.end, holder.midi, holder.amp * 0.8))
            holder.end = t
            added += 1
            continue
        if any(n.start <= t < n.end for n in out):
            continue
        a, b = int((t + 0.02) * T.SR), int((t + 0.25) * T.SR)
        midi, clarity = T.note_pitch(x, a, b)
        if midi is not None and clarity >= 0.9:
            out.append(Note(t, t + 0.2, midi, 0.3))
            added += 1
    out.sort(key=lambda n: n.start)
    for a, b in zip(out, out[1:], strict=False):
        a.end = min(a.end, b.start)
    return out, added


def check_octaves(notes: list[Note], x: np.ndarray) -> int:
    """Puts each note in the octave the bass is actually sounding; returns how many moved.

    For each note the spectrum of its first ~0.3 s is read at the note, an octave under and an
    octave over. The note is the lowest of those that is really there, within FUND_DB of the
    loudest. That fixes both model errors: a ghost an octave under the real note (dark in the
    spectrum), and an overtone reported instead of the note.
    """
    nfft = 8192
    moved = 0
    for n in notes:
        a = int((n.start + 0.02) * T.SR)
        b = min(len(x), int(min(n.end, n.start + 0.3) * T.SR))
        if b - a < int(0.06 * T.SR):
            continue
        spec = np.abs(np.fft.rfft(x[a:b] * np.hanning(b - a), nfft))

        def level(m: int, spec: np.ndarray = spec) -> float:
            f = 440 * 2 ** ((m - 69) / 12)
            lo, hi = int(f * 0.975 * nfft / T.SR), int(np.ceil(f * 1.025 * nfft / T.SR)) + 1
            return float(spec[lo:hi].max()) if hi < len(spec) else 0.0

        cands = [m for m in (n.midi - 12, n.midi, n.midi + 12) if OPEN_LOW <= m <= TOP]
        if len(cands) < 2:
            continue
        levels = {m: level(m) for m in cands}
        loud = max(levels.values())
        if loud <= 0:
            continue
        pick = min(m for m in cands if levels[m] >= loud * 10 ** (-FUND_DB / 20))
        if pick != n.midi:
            n.midi = pick
            moved += 1
    return moved


def drop_silent(notes: list[Note], x: np.ndarray) -> tuple[list[Note], int]:
    """Removes notes where the bass stem is silent; returns (notes, how many went).

    The note model scales its input, so in a silent intro or a stop it can "hear" notes in the
    residue the separation leaves behind. A note stays only if the stem itself, in the first
    100 ms of the note, is within SILENCE_DB of the song's loud playing.
    """
    hop = int(0.01 * T.SR)
    n_fr = len(x) // hop
    if n_fr == 0:
        return notes, 0
    rms = np.sqrt((x[: n_fr * hop].reshape(n_fr, hop) ** 2).mean(axis=1))
    loud = float(np.percentile(rms[rms > 0], 90)) if np.any(rms > 0) else 0.0
    floor = loud * 10 ** (-SILENCE_DB / 20)
    keep = []
    for n in notes:
        a = int(n.start / 0.01)
        if a < n_fr and rms[a : min(n_fr, a + 10)].max() >= floor:
            keep.append(n)
    return keep, len(notes) - len(keep)


def fit_range(notes: list[Note]) -> int:
    """Moves notes into a 4-string bass's range by octaves; returns how many moved up from under low E."""
    raised = 0
    for n in notes:
        while n.midi < OPEN_LOW:
            n.midi += 12
            raised += 1
        while n.midi > TOP:
            n.midi -= 12
    return raised


# ---------------------------------------------------------------- grid and repeats


def quantize(notes: list[Note], b: np.ndarray, start: int) -> dict[float, tuple[float, int, float]]:
    """{beat: (duration, midi, strength)} with beat 0 on grid beat `start`; the stronger note wins a slot."""
    slots: dict[float, tuple[float, int, float]] = {}
    for n in notes:
        s = to_beats(n.start, b) - start
        bt = round(s / GRID) * GRID
        if bt < 0:
            continue
        e = to_beats(n.end, b) - start
        dur = max(GRID, round((e - bt) / GRID) * GRID)
        if bt not in slots or slots[bt][2] < n.amp:
            slots[bt] = (dur, n.midi, n.amp)
    times = sorted(slots)
    for i, bt in enumerate(times[:-1]):
        d, m, a = slots[bt]
        slots[bt] = (min(d, times[i + 1] - bt), m, a)
    return slots


def riff_consensus(slots: dict[float, tuple[float, int, float]], per_bar: int) -> int:
    """Makes copies of the same riff agree, slot by slot; returns how many slots changed.

    A bar is its set of (16th, pitch) hits. Bars at least SIMILAR_BARS alike (Jaccard) form a riff.
    In riffs of 3 or more copies, a slot takes the riff's majority (a note, or silence) when at
    least VOTE_SHARE of the copies agree. Real variations, like a fill at the end of a phrase,
    change too much of a bar to join the riff, so they stay as played.
    """
    steps = int(per_bar / GRID)
    nbars = int(max(slots, default=0) // per_bar) + 1
    bars: list[dict[int, int]] = [{} for _ in range(nbars)]
    for bt, (_, m, _) in slots.items():
        bars[int(bt // per_bar)][int(round((bt % per_bar) / GRID))] = m
    sets = [{(k, v) for k, v in bar.items()} for bar in bars]

    def sim(a: set, c: set) -> float:
        return len(a & c) / len(a | c) if a or c else 1.0

    riffs: list[list[int]] = []
    for i, s in enumerate(sets):
        if len(s) < 2:
            continue
        best = max(riffs, key=lambda r: sim(sets[r[0]], s), default=None)
        if best is not None and sim(sets[best[0]], s) >= SIMILAR_BARS:
            best.append(i)
        else:
            riffs.append([i])
    changed = 0
    for r in riffs:
        if len(r) < 3:
            continue
        for k in range(steps):
            votes = Counter(bars[i].get(k) for i in r)
            choice, n = votes.most_common(1)[0]
            if n < VOTE_SHARE * len(r):
                continue
            for i in r:
                if bars[i].get(k) == choice:
                    continue
                bt = i * per_bar + k * GRID
                if choice is None:
                    slots.pop(bt, None)
                else:
                    old = slots.get(bt)
                    slots[bt] = (old[0] if old else GRID, choice, old[2] if old else 0.0)
                changed += 1
    times = sorted(slots)
    for i, bt in enumerate(times):
        d, m, a = slots[bt]
        nxt = times[i + 1] if i + 1 < len(times) else bt + d
        slots[bt] = (max(GRID, min(d, nxt - bt)), m, a)
    return changed


# ---------------------------------------------------------------- all together


def transcribe(bass_path, full_path, drums_path=None, progress=None, per_bar: int = 4) -> tuple[dict, float]:
    """(chart, offsetSec): the chart's beat 0 is the first downbeat, at offsetSec in the recording."""
    say = progress or (lambda *_: None)
    say(0.02)
    beats, downs = detect_beats(full_path)
    say(0.35)
    x = T.load_mono(bass_path)
    duration = len(x) / T.SR
    say(0.4)
    notes = one_voice(model_notes(bass_path))
    say(0.7)
    notes, replucks = add_replucks(notes, x)
    notes, silent = drop_silent(notes, x)
    # Two candidate grids: the beat tracker's (follows tempo changes) and one steady tempo. Keep
    # the one the bass notes actually sit on.
    starts = [n.start for n in notes]
    grids: dict[str, tuple[np.ndarray, int]] = {}
    fits: dict[str, float] = {}
    if len(beats) >= 8:
        tb, tp = regular_beats(beats, downs, duration, per_bar)
        tb, fits['tracked'] = align(tb, starts)
        grids['tracked'] = (tb, tp)
    sb, sp = steady_grid(x, drums_path, duration, per_bar)
    sb, fits['steady'] = align(sb, starts)
    grids['steady'] = (sb, sp)
    # The tracked grid follows tempo changes, so it wins ties.
    grid = 'tracked' if 'tracked' in fits and fits['tracked'] <= fits['steady'] + 0.02 else 'steady'
    b, phase = grids[grid]
    raised = fit_range(notes)
    octaves = check_octaves(notes, x)
    if len(notes) < 8:
        raise ValueError('Could not hear enough clear bass notes in this song to make a tab')
    # Beat 0 is the last downbeat at or before the first note, so pickups aren't cut off.
    # The grid starts at 0 s; if the first bar would start before it, extend it back.
    first = to_beats(notes[0].start, b) - 0.5 * GRID
    start = phase
    while start > first:
        start -= per_bar
    if start < 0:
        step = b[1] - b[0]
        b = np.concatenate([b[0] + step * np.arange(start, 0), b])
        start = 0
    say(0.8)
    slots = quantize(notes, b, start)
    edits = riff_consensus(slots, per_bar)
    times = sorted(slots)
    pos = T.fingering([slots[t][1] for t in times])
    chart_notes = [
        {'t': T._num(t), 'dur': T._num(slots[t][0]), 'string': s, 'fret': f}
        for t, (s, f) in zip(times, pos, strict=False)
    ]
    tmap = tempo_map(b, start, per_bar)
    total = to_beats(duration, b) - start
    say(1.0)
    chart = {
        'id': '', 'title': '', 'bpm': tmap[0]['bpm'], 'beatsPerBar': per_bar, 'notes': chart_notes,
        'lengthBeats': T._num(max(chart_notes[-1]['t'] + chart_notes[-1]['dur'], int(np.ceil(total / per_bar)) * per_bar)),
        'tempoMap': tmap, 'sections': [], 'droppedNotes': 0,
        'trackName': 'Auto tab', 'autoTab': True, 'transcriber': 2,
        'stats': {'replucks': replucks, 'raisedOctave': raised, 'octaveFixes': octaves, 'riffEdits': edits, 'silentDropped': silent, 'grid': grid,
                  'gridFit': {k: round(v, 3) for k, v in fits.items()}},
    }
    # Easier versions that keep the rhythm (see arrange.py); the game uses them for Rookie and Groove.
    chart['levels'] = arrange.levels(chart)
    return chart, round(float(b[start]), 3)
