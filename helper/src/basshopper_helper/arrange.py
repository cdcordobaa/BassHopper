"""Easier versions of a transcribed bass line that still sound like the song.

The first easy levels kept one note per beat (or per half bar) wherever the bass was, which flattens
a riff into a pulse. These start from the transcription and keep what makes a bass line recognizable:
where it rests, and where it moves to a new note.

  medium  every note that lands on a beat, plus the in-between 8ths where the line moves to a new
          note (repeated 8th chugs are thinned to the beat), plus lone 16th pushes. No 16th runs.
  easy    the notes nearest beats 1 and 3, plus beats 2 and 4 where the note changes, each at its
          real time (never moved onto the beat); in the first five frets.

Rests stay rests in both, so the rhythm is still the song's.
"""

from __future__ import annotations

from . import transcribe as T

MAX_HOLD_MEDIUM = 2.0  # beats: a kept note rings at most this long (to the next kept note)
MAX_HOLD_EASY = 4.0


def _midi(n: dict) -> int:
    return T.OPEN_MIDI[n['string']] + n['fret']


EASY_MAX_FRET = 5


def _lowest(m: int) -> tuple[int, int]:
    """(string, fret) with the lowest fret for this pitch (open strings first); notes that would sit
    above EASY_MAX_FRET even so are played an octave down, same note name."""
    while m - 12 >= T.OPEN_MIDI[0] and min(m - o for o in T.OPEN_MIDI if m - o >= 0) > EASY_MAX_FRET:
        m -= 12
    opts = [(s, m - o) for s, o in enumerate(T.OPEN_MIDI) if 0 <= m - o <= T.MAX_FRET]
    return min(opts, key=lambda p: (p[1], -p[0])) if opts else (0, max(0, m - T.OPEN_MIDI[0]))


def _finish(kept: list[tuple[float, int, float]], max_hold: float, lowest: bool) -> list[dict]:
    """(t, midi, original end) → chart notes: each rings until the next one (or its own end, if sooner)."""
    out = []
    pos = [_lowest(m) for _, m, _ in kept] if lowest else T.fingering([m for _, m, _ in kept])
    for i, ((t, _, end), (s, f)) in enumerate(zip(kept, pos, strict=True)):
        nxt = kept[i + 1][0] if i + 1 < len(kept) else t + max_hold
        dur = min(max_hold, nxt - t, max(end - t, 0.5))
        out.append({'t': T._num(t), 'dur': T._num(max(0.25, dur)), 'string': s, 'fret': f})
    return out


def medium(notes: list[dict]) -> list[dict]:
    ordered = sorted(notes, key=lambda n: n['t'])
    times = [float(n['t']) for n in ordered]
    kept: list[tuple[float, int, float]] = []
    for i, n in enumerate(ordered):
        t, m = times[i], _midi(n)
        frac = t % 1
        on_beat = frac == 0
        moves = frac == 0.5 and (not kept or kept[-1][1] != m)
        # A lone 16th (nothing a 16th before or after it) is a push, not a fast run: keep it where it is.
        lone = frac in (0.25, 0.75) and (i == 0 or t - times[i - 1] > 0.25) and (i + 1 == len(times) or times[i + 1] - t > 0.25)
        if on_beat or moves or lone:
            kept.append((t, m, t + float(n['dur'])))
    return _finish(kept, MAX_HOLD_MEDIUM, lowest=False)


def easy(notes: list[dict], per_bar: int = 4) -> list[dict]:
    by_beat: dict[int, dict] = {}
    for n in sorted(notes, key=lambda n: n['t']):
        t = float(n['t'])
        k = round(t)
        # The note on the beat, or one a 16th either side of it (a push or a lay-back).
        if abs(t - k) <= 0.25 and (k not in by_beat or abs(t - k) < abs(float(by_beat[k]['t']) - k)):
            by_beat[k] = n
    kept: list[tuple[float, int, float]] = []
    for k in sorted(by_beat):
        n = by_beat[k]
        m = _midi(n)
        strong = k % per_bar in (0, 2) if per_bar >= 4 else k % per_bar == 0
        changes = not kept or kept[-1][1] != m
        if strong or not kept or (changes and k - kept[-1][0] >= 1):
            # At the note's real time: a pushed or laid-back note stays where the song plays it.
            kept.append((float(n['t']), m, float(n['t']) + float(n['dur'])))
    return _finish(kept, MAX_HOLD_EASY, lowest=True)


def levels(chart: dict) -> dict[str, list[dict]]:
    """{'groove': medium, 'rookie': easy} for a chart; the game shows them as Groove and Rookie."""
    return {'groove': medium(chart['notes']), 'rookie': easy(chart['notes'], chart.get('beatsPerBar', 4))}
