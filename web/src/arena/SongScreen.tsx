import { useMemo, useState } from 'react'
import { chartToTab } from '../game/chart'
import { useEngine } from '../ui/hooks'
import type { Song, SongChart } from './api'
import type { Mix } from './ArenaSession'
import { DIFFICULTIES, deriveDifficulty, hasAuthoredLevel, type Difficulty } from './difficulty'
import { OffsetNudge } from './OffsetNudge'
import { PracticeControls } from './PracticeControls'
import { defaultPractice, type Practice } from './stepper'
import { loadArena } from './store'
import { barsToRange, loopOptions, type LoopRange } from './sync'
import './arena.css'

const SPEEDS = [0.5, 0.75, 0.9, 1]
/** Slowest the tempo slider goes; below this the stretched audio gets smeary. */
const MIN_SPEED = 0.4
const PREVIEW_BARS = 4

export interface ArenaSettings {
  difficulty: Difficulty
  speed: number
  loop: LoopRange | null
  mix: Mix
  /** Step-through practice (chunks of bars); takes the place of the loop when on. */
  practice: Practice | null
  /** Metronome click during play (set from the ⚙ panel). */
  metronome?: boolean
}

interface Props {
  song: Song
  chart: SongChart | null | undefined
  chartError: string | null
  settings: ArenaSettings
  onSettings: (patch: Partial<ArenaSettings>) => void
  onOffset: (offsetSec: number) => void
  onPlay: () => void
  onFree: () => void
  /** Hear the chosen level played by a synth bass over the band. */
  onAudition: () => void
  onBack: () => void
  onSetup: () => void
}

export function SongScreen({ song, chart, chartError, settings, onSettings, onOffset, onPlay, onFree, onAudition, onBack, onSetup }: Props) {
  const e = useEngine()
  const { difficulty, speed, loop, mix, practice } = settings
  const best = loadArena().songs[song.id] ?? {}
  const loops = useMemo(() => (chart ? loopOptions(chart) : []), [chart])
  const bars = chart ? Math.max(1, Math.ceil(chart.lengthBeats / chart.beatsPerBar)) : 1
  const [customFrom, setCustomFrom] = useState(1)
  const [customTo, setCustomTo] = useState(4)
  const loopKey = loop ? `${loop.startBeat}-${loop.endBeat}` : 'all'

  const preview = useMemo(() => {
    if (!chart) return ''
    const d = deriveDifficulty(chart, difficulty)
    const start = loop?.startBeat ?? 0
    const len = PREVIEW_BARS * chart.beatsPerBar
    const notes = d.notes.filter((n) => n.t >= start && n.t < start + len).map((n) => ({ ...n, t: n.t - start }))
    return chartToTab({ ...d, notes, lengthBeats: len }).join('\n')
  }, [chart, difficulty, loop])

  const guideAvailable = song.stems.includes('bass')
  const bpm = chart ? Math.round(chart.bpm * speed) : null
  const tempoChanges = chart && chart.tempoMap.length > 1

  return (
    <div className="screen arena">
      <header className="screen-head">
        <button className="ghost" onClick={onBack}>← Library</button>
        <h1>
          {song.title}
          {song.artist && <span className="muted"> · {song.artist}</span>}
        </h1>
      </header>

      <p className="tip">🎧 Use headphones or keep the song quiet — the mic hears your speakers.</p>

      {chart === undefined && !chartError && <p className="muted">Loading chart…</p>}
      {chartError && <p className="error">Couldn't load the chart: {chartError}</p>}

      {chart === null && (
        <section className="card">
          <h2>No tab for this song</h2>
          <p className="muted">Import it again with a Guitar Pro file to get a chart. Until then you can play along freely — the neck shows what you're playing. (Auto-transcription comes later.)</p>
        </section>
      )}

      {chart && (
        <>
          <section className="card">
            <h2>Difficulty</h2>
            <div className="arena-diffs">
              {DIFFICULTIES.map((d) => (
                <button key={d.id} className={d.id === difficulty ? 'arena-diff on' : 'arena-diff'} onClick={() => onSettings({ difficulty: d.id })}>
                  <b>{d.label}</b>
                  <span className="muted small">{hasAuthoredLevel(chart, d.id) ? 'Arranged for this song: keeps its rhythm' : d.blurb}</span>
                  <span className="stars">{[1, 2, 3].map((i) => <span key={i} className={i <= (best[d.id]?.stars ?? 0) ? 'lit' : ''}>★</span>)}</span>
                </button>
              ))}
            </div>
            <pre className="tab">{preview}</pre>
            <div className="row">
              <button onClick={onAudition} title="A synth bass plays this level over the band, so you can hear whether it sounds like the song">
                👂 Audition this level
              </button>
              {song.stems.includes('bass') && (
                <a className="muted small" href={`/api/songs/${encodeURIComponent(song.id)}/review`} target="_blank" rel="noreferrer">
                  🔍 Check the tab against the real bass (spectrogram)
                </a>
              )}
            </div>
            {chart.droppedNotes ? <p className="muted small">{chart.droppedNotes} notes were out of 4-string range and left out.</p> : null}
          </section>

          <section className="card">
            <h2>Practice</h2>
            <div className="row">
              <div className="seg">
                {SPEEDS.map((sp) => (
                  <button key={sp} className={sp === speed ? 'on' : ''} onClick={() => onSettings({ speed: sp })}>
                    {Math.round(sp * 100)}%
                  </button>
                ))}
              </div>
              <span className="muted">
                {bpm} BPM{tempoChanges && ' (tempo changes)'}
              </span>
            </div>
            <label className="row arena-speed">
              <span className="muted small">Tempo</span>
              <input
                type="range"
                min={MIN_SPEED}
                max={1}
                step={0.05}
                value={speed}
                onChange={(e) => onSettings({ speed: Number(e.target.value) })}
                aria-label="Practice tempo"
              />
              <b>{Math.round(speed * 100)}%</b>
              {chart && <span className="muted small">{bpm} of {Math.round(chart.bpm)} BPM · pitch stays the same</span>}
            </label>
            <div className="row arena-loop">
              <label>
                <span className="muted small">Loop</span>
                <select
                  value={loopKey}
                  onChange={(ev) => {
                    const v = ev.target.value
                    onSettings({ loop: v === 'all' ? null : (loops.find((l) => `${l.startBeat}-${l.endBeat}` === v) ?? null) })
                  }}
                >
                  <option value="all">Whole song (scored)</option>
                  {loops.map((l) => (
                    <option key={`${l.startBeat}-${l.endBeat}`} value={`${l.startBeat}-${l.endBeat}`}>
                      ⟳ {l.name}
                    </option>
                  ))}
                  {loop && !loops.some((l) => `${l.startBeat}-${l.endBeat}` === loopKey) && <option value={loopKey}>⟳ {loop.name}</option>}
                </select>
              </label>
              <span className="muted small">or bars</span>
              <input type="number" min={1} max={bars} value={customFrom} onChange={(ev) => setCustomFrom(Number(ev.target.value))} />
              <span className="muted small">to</span>
              <input type="number" min={1} max={bars} value={customTo} onChange={(ev) => setCustomTo(Number(ev.target.value))} />
              <button onClick={() => onSettings({ loop: barsToRange(chart.beatsPerBar, Math.min(customFrom, bars), Math.min(customTo, bars)) })}>Loop these</button>
            </div>
            {loop && !practice && <p className="muted small">Loops repeat until you quit; stars are only awarded for whole-song runs.</p>}
            <label className="check arena-step-toggle">
              <input
                type="checkbox"
                checked={practice !== null}
                onChange={(ev) => onSettings({ practice: ev.target.checked ? defaultPractice(difficulty, loop ? Math.floor(loop.startBeat / chart.beatsPerBar) + 1 : 1) : null })}
              />{' '}
              <b>Step through the song:</b> loop a few bars until you play them cleanly, then move on to the next ones
            </label>
            {practice && (
              <>
                <PracticeControls value={practice} totalBars={bars} onChange={(p) => onSettings({ practice: p })} />
                <p className="muted small">Keys while playing: [ previous chunk · R restart it · ] skip ahead · S settings. Chunks with nothing to play are skipped.</p>
              </>
            )}
          </section>
        </>
      )}

      <section className="card">
        <h2>Mixer</h2>
        <div className="sliders">
          <label>
            <span>
              <button className={`mix-toggle ${mix.band > 0 ? 'on' : ''}`} onClick={(ev) => { ev.preventDefault(); onSettings({ mix: { ...mix, band: mix.band > 0 ? 0 : 0.8 } }) }}>
                {mix.band > 0 ? '🔊' : '🔇'} Music
              </button>{' '}
              {song.stems.includes('no_bass') ? '(bass removed)' : '(full mix)'}
            </span>
            <input type="range" min={0} max={1} step={0.01} value={mix.band} onChange={(ev) => onSettings({ mix: { ...mix, band: Number(ev.target.value) } })} />
          </label>
          <label className={guideAvailable ? '' : 'muted'}>
            <span>
              <button className={`mix-toggle ${mix.guide > 0 ? 'on' : ''}`} disabled={!guideAvailable} onClick={(ev) => { ev.preventDefault(); onSettings({ mix: { ...mix, guide: mix.guide > 0 ? 0 : 0.6 } }) }}>
                {mix.guide > 0 ? '🔊' : '🔇'} Guide bass
              </button>{' '}
              {guideAvailable ? '' : '(needs stems)'}
            </span>
            <input type="range" min={0} max={1} step={0.01} disabled={!guideAvailable} value={mix.guide} onChange={(ev) => onSettings({ mix: { ...mix, guide: Number(ev.target.value) } })} />
          </label>
        </div>
        <label className="check">
          <input type="checkbox" checked={mix.duck} disabled={!guideAvailable} onChange={(ev) => onSettings({ mix: { ...mix, duck: ev.target.checked } })} /> Guide bass ducks when you miss
        </label>
        {e.source?.kind === 'mic' && guideAvailable && <p className="muted small">Music and guide bass can be switched on and off while playing too (keys M and G). Guide bass starts muted on a mic — the mic would hear it and score it as you.</p>}
        <div className="row">
          <OffsetNudge offsetSec={song.offsetSec} onNudge={(d) => onOffset(Math.round((song.offsetSec + d) * 1000) / 1000)} />
          <span className="muted small">Fine-tune while playing too, or press T on each beat to auto-sync.</span>
        </div>
      </section>

      {!e.source && chart && (
        <p className="warn">
          No input connected — the game can't hear you. <button onClick={onSetup}>Set up input</button>
        </p>
      )}

      <div className="row center">
        {chart && (
          <button className="primary huge" onClick={onPlay}>
            ▶ {practice ? 'Step through' : loop ? 'Loop' : 'Play'}
          </button>
        )}
        <button className={chart ? 'ghost' : 'primary huge'} onClick={onFree} disabled={chart === undefined && !chartError}>
          🎵 Listen / play along
        </button>
      </div>
    </div>
  )
}
