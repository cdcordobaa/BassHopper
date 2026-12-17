"""A page for checking a tab against the bass itself.

The bass stem is drawn as a constant-Q spectrogram: log-frequency, three bins per semitone, so each
note the bass plays is a bright horizontal line at its pitch (and its overtones are fainter lines an
octave, a twelfth, two octaves up). The chart's notes are drawn on top as outlined boxes, with beat and
bar lines from its tempo map. Where box and line disagree, the tab is wrong. Click a row to hear it.
"""

from __future__ import annotations

import base64
import html
import json
import struct
import zlib
from pathlib import Path

import numpy as np

from . import transcribe as T

LOW, HIGH = 26, 64  # MIDI: D1 (below a 4-string's E, to see drop-tuned notes) .. E4
PER_SEMI = 3
HOP_S = 0.01
ROW_BARS = 8
PX_Y = 3
SR_LOW = T.SR // 4  # the bass and its first overtones fit well under 1.4 kHz
NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']


def resample(x: np.ndarray, factor: int) -> np.ndarray:
    n = len(x) // factor
    spec = np.fft.rfft(x)[: n // 2 + 1]
    return (np.fft.irfft(spec, n) / factor).astype(np.float32)


def cqt(x: np.ndarray, sr: int) -> np.ndarray:
    """|CQT| as (bins, frames): Hann-windowed complex kernels, one per 1/3 semitone, by FFT convolution.

    Q is one semitone (about 17 cycles per window), enough to separate neighbouring notes; the
    price is time smear on the lowest notes (about 0.4 s at low E), so starts are read from the
    tab boxes, pitches from the lines.
    """
    hop = int(HOP_S * sr)
    q = 1 / (2 ** (1 / 12) - 1)
    nfft = 1 << int(np.ceil(np.log2(len(x) + int(q * sr / 36.0) + 1)))
    xf = np.fft.rfft(x, nfft)
    rows = []
    for k in range((HIGH - LOW) * PER_SEMI + 1):
        midi = LOW + k / PER_SEMI
        f = 440 * 2 ** ((midi - 69) / 12)
        n = int(q * sr / f) | 1
        t = np.arange(n) - n // 2
        kern = np.hanning(n) * np.exp(-2j * np.pi * f * t / sr) / n
        # Convolution of a real signal with a complex kernel: do it as two real convolutions.
        re = np.fft.irfft(xf * np.fft.rfft(kern.real, nfft), nfft)
        im = np.fft.irfft(xf * np.fft.rfft(kern.imag, nfft), nfft)
        mag = np.hypot(re, im)[n // 2 : n // 2 + len(x) : hop]
        rows.append(mag)
    return np.array(rows)


def png(rgb: np.ndarray) -> bytes:
    """Minimal PNG encoder for an (h, w, 3) uint8 array."""
    h, w, _ = rgb.shape
    raw = b''.join(b'\x00' + rgb[y].tobytes() for y in range(h))

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF)

    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 6)) + chunk(b'IEND', b'')


def colorize(db: np.ndarray) -> np.ndarray:
    """0..1 → a dark-to-hot palette (black, purple, orange, pale yellow)."""
    stops = np.array([[0, 0, 0], [40, 10, 80], [150, 30, 110], [240, 110, 40], [255, 240, 170]], float)
    pos = db * (len(stops) - 1)
    i = np.clip(pos.astype(int), 0, len(stops) - 2)
    f = (pos - i)[..., None]
    return (stops[i] * (1 - f) + stops[i + 1] * f).astype(np.uint8)


def beat_seconds(chart: dict, offset: float, beat: float) -> float:
    tmap = chart.get('tempoMap') or [{'beat': 0, 'bpm': chart['bpm']}]
    t, prev = 0.0, tmap[0]
    for p in tmap[1:]:
        if p['beat'] >= beat:
            break
        t += (p['beat'] - prev['beat']) * 60 / prev['bpm']
        prev = p
    return offset + t + (beat - prev['beat']) * 60 / prev['bpm']


def alignment(chart: dict, offset: float, bass_path: Path) -> dict:
    """How well the tab's notes line up with the bass stem itself.

    silent       notes placed where the stem is more than 20 dB under its loud playing
    firstNote    when the tab's first note is, and firstSound when the bass actually starts
    medianMs     typical gap between a tab note and the nearest real pluck (+ = tab is late)
    within50     share of tab notes within 50 ms of a real pluck
    suggestMs    a whole-song shift that would center the gaps, when it's worth making
    """
    x = T.load_mono(bass_path)
    hop = int(0.01 * T.SR)
    n_fr = len(x) // hop
    rms = np.sqrt((x[: n_fr * hop].reshape(n_fr, hop) ** 2).mean(axis=1))
    loud = float(np.percentile(rms[rms > 0], 90))
    floor = loud * 0.1
    sounding = np.nonzero(rms >= floor)[0]
    onsets = T.pick_onsets(T.onset_strength(x)) * (T.HOP / T.SR)
    times = [beat_seconds(chart, offset, n['t']) for n in chart['notes']]
    silent = sum(1 for t in times if 0 <= t < n_fr * 0.01 and rms[int(t / 0.01) : int(t / 0.01) + 10].max() < floor)
    gaps = []
    for t in times:
        if len(onsets):
            d = t - onsets[np.argmin(np.abs(onsets - t))]
            if abs(d) <= 0.15:
                gaps.append(d)
    med = float(np.median(gaps)) if gaps else 0.0
    return {
        'notes': len(times),
        'silent': silent,
        'firstNote': round(min(times), 2) if times else None,
        'firstSound': round(float(sounding[0]) * 0.01, 2) if len(sounding) else None,
        'medianMs': round(med * 1000),
        'within50': round(sum(abs(g) <= 0.05 for g in gaps) / max(1, len(times)), 2),
        'suggestMs': round(-med * 1000) if abs(med) > 0.02 else 0,
    }


def spectrogram(bass_path: Path, cache: Path) -> np.ndarray:
    """0..1 log-magnitude CQT of the bass stem, cached next to the song."""
    if cache.exists() and cache.stat().st_mtime >= bass_path.stat().st_mtime:
        return np.load(cache)
    x = resample(T.load_mono(bass_path), T.SR // SR_LOW)
    mag = cqt(x, SR_LOW)
    db = 20 * np.log10(mag + 1e-9)
    top = np.percentile(db, 99.7)
    img = np.clip((db - (top - 60)) / 60, 0, 1).astype(np.float16)
    np.save(cache, img)
    return img


def page(song: dict, song_dir: Path, chart_name: str, charts: list[str], audio_url: str) -> str:
    chart = json.loads((song_dir / chart_name).read_text())
    offset = float(song.get('offsetSec') or 0)
    # A chart written by the new tab maker carries its own offset when it isn't the live one.
    offset = float(chart.get('offsetSec', offset))
    img = spectrogram(song_dir / song['files']['bass'], song_dir / 'review-cqt.npy')
    bins, frames = img.shape
    per_bar = chart.get('beatsPerBar', 4)
    total_beats = chart.get('lengthBeats') or (max((n['t'] + n['dur'] for n in chart['notes']), default=0))
    colors = ['#e45f5f', '#f2b134', '#4fc3f7', '#7bd88f']
    rows_html = []
    bar = 0
    while bar * per_bar < total_beats:
        b0, b1 = bar * per_bar, (bar + ROW_BARS) * per_bar
        t0, t1 = beat_seconds(chart, offset, b0), beat_seconds(chart, offset, b1)
        f0, f1 = max(0, int(t0 / HOP_S)), min(frames, int(t1 / HOP_S))
        if f1 <= f0:
            bar += ROW_BARS
            continue
        tile = colorize(img[::-1, f0:f1].astype(float))
        tile = np.repeat(tile, PX_Y, axis=0)
        w, h = tile.shape[1], tile.shape[0]
        x_of = lambda sec: (sec - t0) / HOP_S - (f0 - t0 / HOP_S)  # noqa: E731
        y_of = lambda midi: h - ((midi - LOW) * PER_SEMI + 1.5) * PX_Y  # noqa: E731
        svg = []
        for bt in range(b0, b1 + 1):
            x = x_of(beat_seconds(chart, offset, bt))
            strong = bt % per_bar == 0
            svg.append(f'<line x1="{x:.1f}" x2="{x:.1f}" y1="0" y2="{h}" class="{"bar" if strong else "beat"}"/>')
            if strong:
                svg.append(f'<text x="{x + 3:.1f}" y="12" class="lbl">{bt // per_bar + 1}</text>')
        for m in range(LOW, HIGH + 1):
            if m % 12 in (4, 9, 2, 7):  # E A D G: the open strings
                y = y_of(m)
                svg.append(f'<line x1="0" x2="{w}" y1="{y:.1f}" y2="{y:.1f}" class="open"/><text x="2" y="{y - 2:.1f}" class="lbl">{NAMES[m % 12]}{m // 12 - 1}</text>')
        for n in chart['notes']:
            if not (b0 <= n['t'] < b1):
                continue
            midi = T.OPEN_MIDI[n['string']] + n['fret']
            xs, xe = x_of(beat_seconds(chart, offset, n['t'])), x_of(beat_seconds(chart, offset, n['t'] + n['dur']))
            y = y_of(midi)
            svg.append(
                f'<rect x="{xs:.1f}" y="{y - 1.5 * PX_Y:.1f}" width="{max(3, xe - xs):.1f}" height="{3 * PX_Y}" '
                f'style="stroke:{colors[n["string"]]}"><title>{NAMES[midi % 12]}{midi // 12 - 1}  string {"EADG"[n["string"]]} fret {n["fret"]}  beat {n["t"]}</title></rect>'
            )
        b64 = base64.b64encode(png(tile)).decode()
        rows_html.append(
            f'<div class="row" data-t="{max(0.0, t0):.3f}"><div class="hdr">bars {bar + 1}–{bar + ROW_BARS} · {max(0.0, t0):.1f}s</div>'
            f'<div class="wrap" style="width:{w}px;height:{h}px"><img src="data:image/png;base64,{b64}" width="{w}" height="{h}"/>'
            f'<svg width="{w}" height="{h}">{"".join(svg)}</svg><div class="head"></div></div></div>'
        )
        bar += ROW_BARS
    pick = ''.join(
        f'<a class="{"on" if c == chart_name else ""}" href="?chart={html.escape(c)}">{html.escape(c)}</a>' for c in charts
    )
    title = html.escape(f"{song.get('title', '')} — {song.get('artist', '')}")
    stats = html.escape(json.dumps(chart.get('stats', {})))
    a = alignment(chart, offset, song_dir / song['files']['bass'])
    ok = a['silent'] == 0 and abs(a['medianMs']) <= 20
    checks = (
        f"<b class='{'good' if ok else 'bad'}'>{'✓ Lined up' if ok else '⚠ Check the alignment'}</b> · "
        f"{a['silent']} of {a['notes']} notes where the bass is silent · "
        f"first note {a['firstNote']}s, bass starts {a['firstSound']}s · "
        f"notes are typically {abs(a['medianMs'])} ms {'late' if a['medianMs'] > 0 else 'early'} vs the real plucks, "
        f"{round(a['within50'] * 100)}% within 50 ms"
        + (f" · suggested sync nudge: {a['suggestMs']:+d} ms" if a['suggestMs'] else '')
    )
    return f"""<!doctype html><html><head><meta charset="utf-8"><title>Review: {title}</title><style>
body{{background:#0b0d16;color:#dfe3f0;font:14px system-ui;margin:16px}}
h1{{font-size:18px;margin:0 0 4px}} .muted{{color:#8a90a8}} .pick a{{margin-right:10px;color:#8ab4ff}} .pick a.on{{color:#fff;font-weight:700}}
.row{{margin:14px 0;cursor:pointer}} .hdr{{color:#8a90a8;font-size:12px;margin-bottom:2px}}
.wrap{{position:relative}} .wrap img,.wrap svg{{position:absolute;left:0;top:0}} .wrap img{{image-rendering:pixelated}}
svg line.beat{{stroke:#ffffff22}} svg line.bar{{stroke:#ffffff77}} svg line.open{{stroke:#4fe3a433;stroke-dasharray:2 4}}
svg .lbl{{fill:#c9cfe6;font-size:10px}} svg rect{{fill:none;stroke-width:1.6}}
.head{{position:absolute;top:0;bottom:0;width:2px;background:#fff;display:none}}
.legend span{{margin-right:12px}} .checks{{margin:6px 0}} .good{{color:#4fe3a4}} .bad{{color:#ffb454}}
</style></head><body>
<h1>{title}</h1>
<div class="muted">Bass stem as a constant-Q spectrogram (bright line = a note being played, at its pitch). Boxes = the tab.
Where a box isn't sitting on a bright line, the tab is wrong there. Click a row to play the bass from there; click again to stop.</div>
<div class="legend"><span style="color:#e45f5f">■ E string</span><span style="color:#f2b134">■ A</span><span style="color:#4fc3f7">■ D</span><span style="color:#7bd88f">■ G</span></div>
<div class="pick">Tab: {pick}</div>
<div class="checks">{checks}</div>
<div class="muted">stats: {stats}</div>
<audio id="a" src="{html.escape(audio_url)}" preload="auto"></audio>
{''.join(rows_html)}
<script>
const a=document.getElementById('a');let cur=null;
document.querySelectorAll('.row').forEach(r=>r.addEventListener('click',()=>{{
  if(cur===r&&!a.paused){{a.pause();return}} cur=r;a.currentTime=+r.dataset.t;a.play()}}));
function tick(){{document.querySelectorAll('.head').forEach(h=>h.style.display='none');
  if(cur&&!a.paused){{const w=cur.querySelector('.wrap');const t0=+cur.dataset.t;const x=(a.currentTime-t0)/{HOP_S};
  const h=w.querySelector('.head');if(x>=0&&x<w.clientWidth){{h.style.left=x+'px';h.style.display='block'}}}}
  requestAnimationFrame(tick)}} tick();
</script></body></html>"""
