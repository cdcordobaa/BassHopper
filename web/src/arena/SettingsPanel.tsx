import { useState } from 'react'
import type { SongChart } from './api'
import { DIFFICULTIES, type Difficulty } from './difficulty'
import { PracticeControls } from './PracticeControls'
import type { ArenaSettings } from './SongScreen'
import { defaultPractice, type Practice } from './stepper'

/** Same floor as the song screen's tempo slider. */
const MIN_SPEED = 0.4

interface Props {
  chart: SongChart
  settings: { difficulty: Difficulty; speed: number; practice: Practice | null }
  /** Where the run is (beats): the default start bar when switching chunks on. */
  currentBeat: number
  metronome: boolean
  onMetronome: (on: boolean) => void
  onApply: (patch: Partial<ArenaSettings>) => void
  onClose: () => void
}

/** The ⚙ panel during a run: the game is paused while it's open. */
export function SettingsPanel({ chart, settings, currentBeat, metronome, onMetronome, onApply, onClose }: Props) {
  const [speed, setSpeed] = useState(settings.speed)
  const [difficulty, setDifficulty] = useState(settings.difficulty)
  const [practice, setPractice] = useState<Practice | null>(settings.practice)
  const totalBars = Math.max(1, Math.ceil(chart.lengthBeats / chart.beatsPerBar))
  const currentBar = Math.min(totalBars, Math.floor(currentBeat / chart.beatsPerBar) + 1)

  const changed = speed !== settings.speed || difficulty !== settings.difficulty || JSON.stringify(practice) !== JSON.stringify(settings.practice)
  const apply = () => {
    if (!changed) return onClose()
    onApply({ speed, difficulty, practice, metronome })
  }

  return (
    <div className="arena-panel" role="dialog" aria-label="Settings" onKeyDown={(ev) => ev.key === 'Escape' && onClose()}>
      <h2>⚙ Settings <span className="muted small">(paused)</span></h2>

      <label className="row arena-speed">
        <span className="muted small">Tempo</span>
        <input type="range" min={MIN_SPEED} max={1} step={0.05} value={speed} onChange={(ev) => setSpeed(Number(ev.target.value))} aria-label="Tempo" />
        <b>{Math.round(speed * 100)}%</b>
        <span className="muted small">{Math.round(chart.bpm * speed)} BPM</span>
      </label>

      <div className="row">
        <span className="muted small">Difficulty</span>
        <div className="seg">
          {DIFFICULTIES.map((d) => (
            <button key={d.id} className={d.id === difficulty ? 'on' : ''} onClick={() => setDifficulty(d.id)}>
              {d.label}
            </button>
          ))}
        </div>
      </div>

      <label className="check">
        <input
          type="checkbox"
          checked={practice !== null}
          onChange={(ev) => setPractice(ev.target.checked ? defaultPractice(difficulty, currentBar) : null)}
        />{' '}
        <b>Step through:</b> practice in chunks of bars, moving on once each is clean
      </label>
      {practice && <PracticeControls value={practice} totalBars={totalBars} onChange={setPractice} />}

      <label className="check">
        <input type="checkbox" checked={metronome} onChange={(ev) => onMetronome(ev.target.checked)} /> Metronome click while playing <span className="muted small">(applies right away)</span>
      </label>
      <p className="muted small">Volume: the mixer under the highway works live (M / G). Tempo, difficulty and chunk changes restart from the start of the current {settings.practice ? 'chunk' : 'bar'}.</p>

      <div className="row center">
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={apply}>
          {changed ? 'Apply & resume' : 'Resume'}
        </button>
      </div>
    </div>
  )
}
