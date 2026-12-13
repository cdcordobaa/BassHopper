import { useEffect, useRef, useState } from 'react'
import { DRUM_STYLES } from '../audio/band'
import { engine } from '../audio/engine'
import { loadKit } from '../audio/kit'
import { useEngine } from '../ui/hooks'
import { Coach, DENSITY_NAME, notesPerSec, type GymLevel } from './coach'
import { DRILLS } from './drills'
import { GymSession, type StretchStats } from './GymSession'
import { clock, lastDays, loadGym, recordStretch, saveGym, startLevel, type GymRecords, type GymSettings } from './store'
import './gym.css'

const BREAK_OPTIONS = [0, 10, 12, 15, 20]
const BREAK_SECONDS = 60
const STRETCHES = [
  'Open both hands wide, then make a soft fist. Five times.',
  'Arm straight out, palm up: gently pull the fingers back with the other hand. 15 seconds each side.',
  'Roll your shoulders back slowly, five times.',
  'Shake your hands out loosely, like flicking off water.',
  'Look at something far away for a few seconds.',
]

interface Totals {
  seconds: number
  hits: number
  misses: number
  maxCombo: number
}

type Phase =
  | { name: 'setup' }
  | { name: 'playing'; run: number; playedBefore: number }
  | { name: 'break'; left: number; totals: Totals }
  | { name: 'done'; totals: Totals }

const levelText = (l: GymLevel) => `${DENSITY_NAME[l.density]} at ${l.bpm} BPM (${notesPerSec(l).toFixed(1)} notes/s)`

export function Gym({ onBack, onSetup }: { onBack: () => void; onSetup: () => void }) {
  const e = useEngine()
  const [records, setRecords] = useState<GymRecords>(loadGym)
  const [phase, setPhase] = useState<Phase>({ name: 'setup' })
  // The coach is a mutable object that lives across stretches; state only holds the reference.
  const [coach, setCoach] = useState<Coach | null>(null)
  const totals = useRef<Totals>({ seconds: 0, hits: 0, misses: 0, maxCombo: 0 })
  const runs = useRef(0)
  const settings = records.settings

  const update = (r: GymRecords) => {
    saveGym(r)
    setRecords(r)
  }
  const set = (p: Partial<GymSettings>) => update({ ...records, settings: { ...records.settings, ...p } })
  // Settings can change mid-session; keep the latest records reachable from callbacks.
  const latest = useRef(records)
  useEffect(() => {
    latest.current = records
  }, [records])

  const play = async () => {
    const ctx = await engine.context()
    await loadKit(ctx).catch(() => null)
    runs.current++
    setPhase({ name: 'playing', run: runs.current, playedBefore: totals.current.seconds })
  }

  const begin = async () => {
    setCoach(new Coach({ drills: settings.drills, start: startLevel(records), cleanSpreadMs: settings.rookie ? 55 : 40 }))
    totals.current = { seconds: 0, hits: 0, misses: 0, maxCombo: 0 }
    await play()
  }

  /** Adds a finished stretch to the workout totals and the saved records; returns the totals. */
  const bank = (c: Coach, s: StretchStats): Totals => {
    const t = totals.current
    t.seconds += s.seconds
    t.hits += s.hits
    t.misses += s.misses
    t.maxCombo = Math.max(t.maxCombo, s.maxCombo)
    update(recordStretch(latest.current, { seconds: s.seconds, peak: c.peak, maxCombo: s.maxCombo }))
    return { ...t }
  }

  // Break countdown.
  useEffect(() => {
    if (phase.name !== 'break') return
    if (phase.left <= 0) return
    const id = setTimeout(() => setPhase({ ...phase, left: phase.left - 1 }), 1000)
    return () => clearTimeout(id)
  }, [phase])

  if (phase.name === 'playing' && coach) {
    return (
      <GymSession
        key={phase.run}
        coach={coach}
        settings={settings}
        set={set}
        playedBefore={phase.playedBefore}
        onBreak={(s) => setPhase({ name: 'break', left: BREAK_SECONDS, totals: bank(coach, s) })}
        onEnd={(s) => setPhase({ name: 'done', totals: bank(coach, s) })}
      />
    )
  }

  if (phase.name === 'break' && coach) {
    const c = coach
    return (
      <div className="screen gym">
        <h1>Stretch break 🌿</h1>
        <p className="muted">
          {clock(phase.totals.seconds)} played. Short rests help you play better afterwards, and they protect your hands.
        </p>
        <div className="gym-break-timer">{phase.left > 0 ? clock(phase.left) : 'Ready when you are'}</div>
        <section className="card">
          <ul className="gym-stretches">
            {STRETCHES.map((s) => <li key={s}>{s}</li>)}
          </ul>
        </section>
        <p>You're at <b>{levelText(c.level)}</b>. The next stretch picks up a little slower to warm back in.</p>
        <div className="row center">
          <button
            className="primary huge"
            onClick={() => {
              c.warmBackIn()
              void play()
            }}
          >
            {phase.left > 0 ? 'Skip and keep going' : '▶ Keep going'}
          </button>
          <button className="ghost" onClick={() => setPhase({ name: 'done', totals: phase.totals })}>Finish workout</button>
        </div>
      </div>
    )
  }

  if (phase.name === 'done') {
    const c = coach
    const t = phase.totals
    const total = t.hits + t.misses
    return (
      <div className="screen gym results">
        <h1>Workout done 💪</h1>
        <div className="result-grid">
          <div><b>{clock(t.seconds)}</b>played</div>
          <div><b>{total ? Math.round((t.hits / total) * 100) : 0}%</b>notes hit</div>
          <div><b>{t.maxCombo}</b>best combo</div>
          <div><b>{c?.peak ? notesPerSec(c.peak).toFixed(1) : '–'}</b>top clean notes/s</div>
        </div>
        {c?.peak ? (
          <p>Fastest clean playing: <b>{levelText(c.peak)}</b>. Next time starts a little under that.</p>
        ) : (
          <p className="muted">No fully clean phrase yet. That comes; the Gym slows down until it's comfortable.</p>
        )}
        {records.best && <p className="muted">All-time best: {levelText(records.best)}</p>}
        <div className="row center">
          <button className="primary" onClick={begin}>↻ Another round</button>
          <button className="ghost" onClick={() => setPhase({ name: 'setup' })}>Gym</button>
          <button className="ghost" onClick={onBack}>Home</button>
        </div>
      </div>
    )
  }

  const start = startLevel(records)
  const week = lastDays(records)
  const maxSec = Math.max(60, ...week.map((d) => d.day.seconds))
  const toggle = (id: (typeof DRILLS)[number]['id']) => {
    const on = settings.drills.includes(id)
    const next = on ? settings.drills.filter((d) => d !== id) : DRILLS.filter((d) => d.id === id || settings.drills.includes(d.id)).map((d) => d.id)
    if (next.length) set({ drills: next })
  }

  return (
    <div className="screen gym">
      <header className="screen-head">
        <button className="ghost" onClick={onBack}>← Home</button>
        <h1>Dexterity Gym</h1>
      </header>

      <section className="card">
        <p>
          An endless workout that rotates drills every few bars, changes the rhythm, moves around the neck and keeps you right at
          the edge: it speeds up after clean phrases and eases off when it gets messy.
        </p>
        <p className="muted small">
          Every 4 bars: two straight, one in a long-short or short-long rhythm, then a <b>burst</b> (a quick beat, then a long note to
          relax on). A rest bar every 8. Clean means 90% of notes hit and even timing.
        </p>
      </section>

      <section className="card">
        <h2>Drills in the rotation</h2>
        <div className="gym-drills">
          {DRILLS.map((d) => (
            <button key={d.id} className={`gym-drill ${settings.drills.includes(d.id) ? 'on' : ''}`} onClick={() => toggle(d.id)}>
              <b>{d.name}</b>
              <span>{d.trains}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="card">
        <h2>Settings</h2>
        <div className="row">
          <div className="seg">
            <button className={settings.backing === 'click' ? 'on' : ''} onClick={() => set({ backing: 'click' })}>⏱ Click</button>
            <button className={settings.backing === 'drums' ? 'on' : ''} onClick={() => set({ backing: 'drums' })}>🥁 Drums</button>
          </div>
          {settings.backing === 'drums' && (
            <div className="seg">
              {DRUM_STYLES.map((d) => (
                <button key={d.id} className={d.id === settings.style ? 'on' : ''} onClick={() => set({ style: d.id })}>
                  {d.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="row">
          <span>Stretch break every</span>
          <div className="seg">
            {BREAK_OPTIONS.map((m) => (
              <button key={m} className={m === settings.breakEvery ? 'on' : ''} onClick={() => set({ breakEvery: m })}>
                {m === 0 ? 'Off' : `${m} min`}
              </button>
            ))}
          </div>
          <label className="check">
            <input type="checkbox" checked={settings.rookie} onChange={(ev) => set({ rookie: ev.target.checked })} /> Rookie timing
          </label>
        </div>
      </section>

      <section className="card gym-records">
        <div>
          <h2>Your week</h2>
          <div className="gym-week">
            {week.map(({ date, day }) => (
              <div key={date} className="gym-day" title={`${date}: ${clock(day.seconds)}${day.peakRate ? `, ${day.peakRate.toFixed(1)} notes/s` : ''}`}>
                <div className="gym-day-bar" style={{ height: `${(day.seconds / maxSec) * 100}%` }} />
                <span>{new Date(`${date}T12:00`).toLocaleDateString(undefined, { weekday: 'narrow' })}</span>
              </div>
            ))}
          </div>
        </div>
        <div>
          <p>Starts at <b>{levelText(start)}</b>{records.last ? ', a little under your last peak' : ''}.</p>
          {records.best && <p className="muted">All-time best: {levelText(records.best)} · best combo {records.bestCombo}</p>}
        </div>
      </section>

      {!e.source && (
        <p className="warn">
          No input connected: the game can't hear you. <button onClick={onSetup}>Set up input</button>
        </p>
      )}
      <div className="row center">
        <button className="primary huge" onClick={begin}>▶ Start workout</button>
      </div>
    </div>
  )
}
