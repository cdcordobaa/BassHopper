"""The second-generation auto-tab's own logic (the models themselves are exercised by scripts/bench_autotab.py)."""

import numpy as np
import pytest

from basshopper_helper import arrange, bassline
from basshopper_helper.bassline import Note
from basshopper_helper.transcribe import OPEN_MIDI, SR


def test_regular_beats_thins_double_time_and_fills_gaps():
    pulse = 0.5
    beats = list(np.arange(1, 9, pulse))
    beats += list(np.arange(9, 12, pulse / 2))  # a stretch tracked in eighths
    beats += [12.0, 13.0, 13.5, 14.0]  # a skipped beat at 12.5
    b, _ = bassline.regular_beats(np.array(beats), np.array([1.0, 3.0]), duration=15.0)
    ibi = np.diff(b)
    assert np.allclose(ibi, pulse, atol=0.02)
    assert b[0] < pulse  # extended back toward the start of the song


def test_regular_beats_counts_a_too_fast_tracker_at_bass_tempo():
    b, _ = bassline.regular_beats(np.arange(0, 10, 0.12), np.array([0.0]), duration=10.0)
    assert 60 <= 60 / np.median(np.diff(b)) <= 180


def test_one_voice_keeps_the_fundamental_and_drops_overtones():
    notes = [
        Note(1.00, 1.5, 33, 0.6), Note(1.01, 1.5, 45, 0.9),  # A1 heard with its octave: keep A1
        Note(2.00, 2.5, 28, 0.8), Note(2.05, 2.4, 47, 0.7),  # a twelfth over E1, a moment later: overtone
        Note(3.00, 3.5, 33, 0.8), Note(3.25, 3.5, 45, 0.8),  # a real octave jump a 16th later: keep both
    ]
    out = bassline.one_voice(notes)
    assert [(round(n.start, 2), n.midi) for n in out] == [(1.0, 33), (2.0, 28), (3.0, 33), (3.25, 45)]


def test_check_octaves_moves_a_ghost_up_to_the_sounding_octave():
    t = np.arange(int(0.5 * SR)) / SR
    f2 = 440 * 2 ** ((41 - 69) / 12)  # F2 is what sounds
    x = (0.5 * np.sin(2 * np.pi * f2 * t)).astype(np.float32)
    notes = [Note(0.05, 0.45, 29, 1.0)]  # the model said F1
    assert bassline.check_octaves(notes, x) == 1
    assert notes[0].midi == 41


def test_grid_fit_prefers_the_grid_that_puts_notes_on_beats():
    b = np.arange(0, 20, 0.5)
    on_beats = [k * 0.5 for k in range(30)]
    assert bassline.grid_fit(b, on_beats) < bassline.grid_fit(b + 0.125, on_beats)
    grid, _ = bassline.align(b + 0.06, on_beats)
    assert abs(grid[0] - b[0]) < 0.006


def test_riff_consensus_fixes_a_stray_note_but_keeps_a_fill():
    riff = {0.0: 33, 1.0: 33, 1.5: 36, 2.0: 38, 3.0: 33}
    slots = {}
    for bar in range(4):
        for t, m in riff.items():
            slots[bar * 4 + t] = (0.5, m, 1.0)
    slots[1 * 4 + 1.5] = (0.5, 37, 1.0)  # one copy has a wrong note
    fill = {16.0: 33, 16.25: 35, 16.5: 36, 16.75: 38, 17.0: 40, 17.5: 41, 18.0: 43, 19.0: 45}
    for t, m in fill.items():
        slots[t] = (0.25, m, 1.0)
    changed = bassline.riff_consensus(slots, 4)
    assert changed == 1
    assert slots[5.5][1] == 36
    assert all(slots[t][1] == m for t, m in fill.items())


def chart_note(t, midi, dur=0.5):
    for s in (3, 2, 1, 0):
        if midi - OPEN_MIDI[s] >= 0:
            return {'t': t, 'dur': dur, 'string': s, 'fret': midi - OPEN_MIDI[s]}
    raise ValueError(midi)


def midis(notes):
    return [(n['t'], OPEN_MIDI[n['string']] + n['fret']) for n in notes]


def test_medium_keeps_beats_moves_and_pushes_but_thins_chugs_and_runs():
    full = [chart_note(t, m) for t, m in [
        (0, 34), (0.5, 34), (1, 34), (1.5, 36),  # chug then a move on the "and"
        (2.25, 41),  # a lone pushed 16th
        (3, 41), (3.25, 43), (3.5, 45), (3.75, 46),  # a 16th run
    ]]
    out = midis(arrange.medium(full))
    assert out == [(0, 34), (1, 34), (1.5, 36), (2.25, 41), (3, 41), (3.5, 45)]


def test_easy_keeps_strong_beats_and_changes_and_stays_low():
    full = [chart_note(t, m) for t, m in [(0, 34), (1, 34), (2, 36), (3, 41), (4, 58), (5.75, 58)]]
    out = arrange.easy(full)
    assert [t for t, _ in midis(out)] == [0, 2, 3, 4, 5.75]  # the push on 6 stays a 16th early
    assert all(n['fret'] <= arrange.EASY_MAX_FRET for n in out)
    assert midis(out)[3][1] % 12 == 58 % 12  # same note name, lower octave


@pytest.mark.skipif(not bassline.available(), reason='auto-tab v2 models not installed')
def test_models_are_importable():
    from basic_pitch import FilenameSuffix, build_icassp_2022_model_path

    assert build_icassp_2022_model_path(FilenameSuffix.onnx).exists()


def test_drop_silent_removes_notes_where_the_stem_is_quiet():
    t = np.arange(int(4 * SR)) / SR
    x = np.where(t >= 2, 0.3 * np.sin(2 * np.pi * 55 * t), 1e-5 * np.sin(2 * np.pi * 55 * t)).astype(np.float32)
    notes = [Note(0.5, 0.9, 33, 0.9), Note(1.2, 1.6, 33, 0.9), Note(2.1, 2.5, 33, 0.9), Note(3.0, 3.4, 33, 0.5)]
    kept, dropped = bassline.drop_silent(notes, x)
    assert dropped == 2
    assert [n.start for n in kept] == [2.1, 3.0]


def test_easy_starts_on_a_weak_beat_too():
    out = arrange.easy([chart_note(1, 33), chart_note(2, 33), chart_note(3, 36)])
    assert [t for t, _ in midis(out)] == [1, 2, 3]


def test_easy_keeps_a_late_note_where_it_is_played():
    out = arrange.easy([chart_note(0, 33), chart_note(2.25, 36)])
    assert [t for t, _ in midis(out)] == [0, 2.25]
