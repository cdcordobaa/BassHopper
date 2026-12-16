import { useEffect, useRef, useState } from 'react'
import { DRUM_STYLES, playChordStab, playDrumStep } from '../audio/band'
import { engine } from '../audio/engine'
import type { TimedNote } from '../game/chart'
import { NORMAL_WINDOWS, ROOKIE_WINDOWS, Scorer, type Grade } from '../game/scorer'
import { midiToName, positionToMidi, STRINGS } from '../music/notes'
import { Fretboard, marksForMidi, type Mark } from '../ui/Fretboard'
import { Highway, type HighwayState } from '../ui/Highway'
import { useCurrentNote } from '../ui/hooks'
import { BEATS, DENSITY_NAME, notesPerSec, XP_TO_PASS, type BarPlan, type Coach } from './coach'
import { findDrill } from './drills'
import { clock, type GymSettings } from './store'

/** How far ahead bars are planned. Short, so tempo changes land soon after you earn them. */
const LOOKAHEAD = 2.5

export interface StretchStats {
  seconds: number
  hits: number
  misses: number
  maxCombo: number
}

interface Props {
  coach: Coach
  settings: GymSettings
  set: (p: Partial<GymSettings>) => void
  /** Seconds already played before this stretch (for the break timer and clock). */
  playedBefore: number
  onBreak: (s: StretchStats) => void
  onEnd: (s: StretchStats) => void
}

interface Bar {
  plan: BarPlan
  start: number
  end: number
  first: number
  count: number
  reported: boolean
}

interface Hud {
  combo: number
  bar: BarPlan | null
  counting: number
  seconds: number
  /** Seconds since this stretch started (the break timer counts from here). */
  stretch: number
  news: { text: string; id: number } | null
  stopping: boolean
}

type Feedback = { text: string; cls: string; id: number }

export function GymSession({ coach, settings, set, playedBefore, onBreak, onEnd }: Props) {
  const hw = useRef<HighwayState>(null!)
  const live = useRef(settings)
  useEffect(() => {
    live.current = settings
  }, [settings])
  const [hud, setHud] = useState<Hud>({ combo: 0, bar: null, counting: BEATS, seconds: playedBefore, stretch: 0, news: null, stopping: false })
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [target, setTarget] = useState<Mark[]>([])
  const playing = useCurrentNote()
  const endNow = useRef<() => void>(() => {})

  useEffect(() => {
    const ctx = engine.ctx!
    const outLat = engine.outputLatency()
    const latency = () => (engine.profile?.latencyMs ?? 0) / 1000
    const windowsFor = (rookie: boolean) => (rookie ? ROOKIE_WINDOWS : NORMAL_WINDOWS)

    const timed: TimedNote[] = []
    const sc = new Scorer(timed, windowsFor(live.current.rookie))
    const deltas = new Map<number, number>()
    const beatTimes: number[] = []
    const steps: { time: number; step: number; root: number; spb: number }[] = []
    const bars: Bar[] = []
    const bus = ctx.createGain()
    bus.connect(ctx.destination)

    // One bar of count-in at the coach's current tempo.
    const spb0 = 60 / coach.level.bpm
    const t0 = ctx.currentTime + 0.5
    for (let b = 0; b < BEATS; b++) engine.click(t0 + b * spb0, b === 0, bus)
    let nextBarStart = t0 + BEATS * spb0

    let hits = 0
    let misses = 0
    let maxCombo = 0
    let stopAfter: number | null = null
    let stopReason: 'break' | 'end' = 'end'
    let stopped = false
    let lastNews: string | null = coach.news
    let newsId = 0
    let fbId = 0
    const bursts: HighwayState['bursts'] = []

    hw.current = { notes: timed, grades: sc.grades, now: () => engine.now() - outLat, beatTimes, beatsPerBar: BEATS, showNames: false, bursts }

    const addBar = () => {
      const plan = coach.next()
      const spb = 60 / plan.bpm
      const start = nextBarStart
      const first = timed.length
      const notes: TimedNote[] = plan.notes.map((n, i) => ({
        idx: first + i,
        time: start + n.t * spb,
        end: start + (n.t + n.dur) * spb,
        midi: positionToMidi(n.string, n.fret),
        string: n.string,
        fret: n.fret,
      }))
      sc.append(notes)
      for (let b = 0; b < BEATS; b++) beatTimes.push(start + b * spb)
      for (let s = 0; s < BEATS * 4; s++) steps.push({ time: start + (s * spb) / 4, step: s, root: plan.root, spb })
      nextBarStart = start + BEATS * spb
      bars.push({ plan, start, end: nextBarStart, first, count: notes.length, reported: false })
      return plan
    }

    const say = (text: string, cls: string) => setFeedback({ text, cls, id: ++fbId })
    const onGrade = (idx: number, grade: Grade, delta?: number) => {
      if (grade === 'miss') misses++
      else {
        hits++
        bursts.push({ string: timed[idx].string, time: engine.now() - outLat, grade })
      }
      if (delta !== undefined) deltas.set(idx, delta)
      maxCombo = Math.max(maxCombo, sc.combo)
      if (grade === 'miss') say('MISS', 'g-miss')
      else if (delta !== undefined && Math.abs(delta) >= 0.03) say(delta > 0 ? 'late' : 'early', `g-${grade}`)
    }

    const offNote = engine.onNote((ev) => {
      if (ev.type !== 'on' || stopped) return
      const r = sc.onNote(ev.midi, ev.time - latency())
      if (!r) return
      if (r.kind === 'wrong') say(`${r.played}, needed ${r.needed}`, 'g-wrong')
      else onGrade(r.idx, r.grade, r.delta)
    })

    const stats = (): StretchStats => {
      const playedTo = Math.min(engine.now(), bars.length ? bars[bars.length - 1].end : t0)
      const seconds = Math.max(0, playedTo - (t0 + BEATS * spb0))
      return { seconds, hits, misses, maxCombo }
    }

    let nextStep = 0
    let raf = 0
    let lastTarget = -1
    const loop = () => {
      raf = requestAnimationFrame(loop)
      const cfg = live.current
      const now = engine.now()
      sc.windows = windowsFor(cfg.rookie)
      coach.cleanSpread = cfg.rookie ? 55 : 40

      const stretch = Math.max(0, now - (t0 + BEATS * spb0))
      const played = playedBefore + stretch
      // Plan bars ahead. A break (or End) waits for the end of a rest bar, so it never cuts a phrase.
      while (stopAfter === null && nextBarStart < now + LOOKAHEAD) {
        const breakDue = cfg.breakEvery > 0 && stretch >= cfg.breakEvery * 60
        const plan = addBar()
        if (breakDue && plan.kind === 'rest') {
          stopAfter = nextBarStart
          stopReason = 'break'
        }
      }

      for (const j of sc.tick(now)) onGrade(j.idx, j.grade)

      // Report finished bars to the coach.
      for (const b of bars) {
        if (b.reported) continue
        const done = b.count === 0 ? now > b.end : sc.grades.slice(b.first, b.first + b.count).every((g) => g !== null)
        if (!done) break
        b.reported = true
        let h = 0
        const offsets: number[] = []
        for (let i = b.first; i < b.first + b.count; i++) {
          if (sc.grades[i] === 'miss') continue
          h++
          const d = deltas.get(i)
          if (d !== undefined) offsets.push(d)
        }
        coach.report({ bar: b.plan.index, hits: h, total: b.count, offsets })
      }

      while (nextStep < steps.length && steps[nextStep].time < now + 0.1) {
        const st = steps[nextStep]
        if (st.time >= now - 0.02) {
          if (cfg.backing === 'click') {
            if (st.step % 4 === 0) engine.click(st.time, st.step === 0, bus)
          } else {
            playDrumStep(ctx, cfg.style, st.step, st.time, bus)
            // Band: a chord on beats 1 and 3, on the phrase's key note, so each phrase sounds like a new part of a song.
            if (cfg.backing === 'band' && st.step % 8 === 0) playChordStab(ctx, st.root, st.time, st.spb * 1.6, bus)
          }
        }
        nextStep++
      }

      const doneNow = coach.checkGoals({ combo: maxCombo, seconds: played })
      if (doneNow.length) coach.news = `🎯 Goal done: ${doneNow[0].text}`
      if (coach.news !== lastNews) {
        lastNews = coach.news
        if (coach.news) newsId++
      }
      const heard = now - outLat
      const cur = bars.find((b) => heard >= b.start && heard < b.end) ?? null
      const counting = heard < t0 + BEATS * spb0 ? Math.max(1, Math.floor((heard - t0) / spb0) + 1) : 0
      setHud({
        combo: sc.combo,
        bar: cur?.plan ?? null,
        counting,
        seconds: played,
        stretch,
        news: lastNews ? { text: lastNews, id: newsId } : null,
        stopping: stopAfter !== null,
      })

      const next = sc.nextUnjudged()
      const nextIdx = next ? next.idx : -1
      if (nextIdx !== lastTarget) {
        lastTarget = nextIdx
        setTarget(next ? [{ string: next.string, fret: next.fret, kind: 'target', label: String(next.fret) }] : [])
      }

      if (stopAfter !== null && !stopped && heard > stopAfter + 0.3) {
        stopped = true
        cancelAnimationFrame(raf)
        const s = stats()
        if (stopReason === 'break') onBreak(s)
        else onEnd(s)
      }
    }
    raf = requestAnimationFrame(loop)

    endNow.current = () => {
      if (stopped) return
      stopped = true
      cancelAnimationFrame(raf)
      onEnd(stats())
    }

    return () => {
      cancelAnimationFrame(raf)
      offNote()
      bus.disconnect()
    }
    // One stretch per mount; the parent remounts with a new key after a break.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const bar = hud.bar
  const drill = bar ? findDrill(bar.drill) : null
  const lvl = coach.level
  const breakIn = settings.breakEvery > 0 ? Math.max(0, settings.breakEvery * 60 - hud.stretch) : null
  const marks: Mark[] = [...target, ...marksForMidi(playing, 'played').slice(0, 2)]
  const spread = coach.lastSpread

  return (
    <div className="screen play gym-play">
      <div className="hud">
        <button className="ghost" onClick={() => endNow.current()} title="End the workout">✕ End</button>
        <div className="hud-title">
          {drill ? (
            <>
              {bar?.peek && <span className="gym-tag peek">👀 sneak peek</span>}
              {bar?.review && <span className="gym-tag review">↺ from earlier</span>}
              <b>{drill.name}</b> <span className="muted small">{drill.trains}</span>
            </>
          ) : (
            'Gym'
          )}
        </div>
        {coach.stages.length > 1 && (
          <div
            className="gym-meter"
            title={`Next stage: play cleanly at ${coach.current.bpm[1]} BPM, or fill the XP meter (${coach.xp[coach.stage]}/${XP_TO_PASS}) with decent phrases`}
          >
            <b className="gym-stage-name">{coach.current.name}</b>
            <span>stage {coach.stage + 1}/{coach.stages.length}</span>
            <div className="gym-progress"><div style={{ width: `${coach.tempoProgress * 100}%` }} /></div>
            <div className="gym-progress xp"><div style={{ width: `${coach.xpProgress * 100}%` }} /></div>
            <span>tempo · xp</span>
          </div>
        )}
        <div className="gym-meter">
          <b>{lvl.bpm}</b>
          <span>BPM · {DENSITY_NAME[lvl.density]}</span>
        </div>
        <div className="gym-meter">
          <b>{notesPerSec(lvl).toFixed(1)}</b>
          <span>notes/s</span>
        </div>
        <div className="gym-meter" title="How even your timing was in the last phrase (lower is tighter)">
          <b>{spread === null ? '–' : `±${Math.round(spread)}`}</b>
          <span>ms spread</span>
        </div>
        <div className="gym-goals">
          {coach.goals.map((g) => (
            <span key={g.key} className={`gym-goal ${g.done ? 'done' : ''}`}>{g.done ? '✓' : '🎯'} {g.text}</span>
          ))}
        </div>
        <div className={`hud-combo ${hud.combo >= 10 ? 'hot' : ''}`}>{hud.combo} combo</div>
        <div className="gym-meter">
          <b>{clock(hud.seconds)}</b>
          <span>{breakIn === null ? 'played' : hud.stopping ? 'break after this' : `break in ${clock(breakIn)}`}</span>
        </div>
      </div>
      <div className="live-controls">
        <div className="row">
          <div className="seg">
            <button className={settings.backing === 'click' ? 'on' : ''} onClick={() => set({ backing: 'click' })}>⏱ Click</button>
            <button className={settings.backing === 'drums' ? 'on' : ''} onClick={() => set({ backing: 'drums' })}>🥁 Drums</button>
            <button className={settings.backing === 'band' ? 'on' : ''} onClick={() => set({ backing: 'band' })}>🎸 Band</button>
          </div>
          {settings.backing !== 'click' && (
            <div className="seg">
              {DRUM_STYLES.map((d) => (
                <button key={d.id} className={d.id === settings.style ? 'on' : ''} onClick={() => set({ style: d.id })}>
                  {d.label}
                </button>
              ))}
            </div>
          )}
          <label className="check">
            <input type="checkbox" checked={settings.rookie} onChange={(ev) => set({ rookie: ev.target.checked })} /> Rookie timing
          </label>
        </div>
      </div>
      <div className="stage">
        <Highway state={hw} />
        {hud.counting > 0 && <div className="countin">{hud.counting}</div>}
        {bar && (
          <div key={`${bar.phrase}-${bar.kind}`} className={`gym-cue ${bar.kind}`}>
            {bar.kind === 'burst' ? '⚡ ' : bar.kind === 'rest' ? '🌬 ' : bar.kind === 'variant' ? '🎵 ' : ''}
            {bar.kind === 'variant' ? `${bar.rhythm}: ` : ''}
            {bar.cue}
          </div>
        )}
        {hud.news && (
          <div key={hud.news.id} className="gym-news">
            {hud.news.text}
          </div>
        )}
        {feedback && (
          <div key={feedback.id} className={`feedback ${feedback.cls}`}>
            {feedback.text}
          </div>
        )}
        <div className="now-playing">
          {playing !== null ? (
            <>
              <span>hearing</span> <b>{midiToName(playing, false)}</b>
            </>
          ) : (
            <span>…</span>
          )}
        </div>
      </div>
      <div className="play-neck">
        <Fretboard marks={marks} compact />
        <div className="legend">
          <span className="lg-target">● next note</span> <span className="lg-played">● what you're playing</span>
          {STRINGS.map((s) => <span key={s.name} style={{ color: s.color }}>{s.name}</span>)}
        </div>
      </div>
    </div>
  )
}
