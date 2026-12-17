import { useEffect, useRef, useState } from 'react'
import { pluckBass } from '../audio/bassSynth'
import { engine } from '../audio/engine'
import { beatToSec, secToBeat, type TimedNote } from '../game/chart'
import { pickGoldRuns } from '../game/gold'
import { NORMAL_WINDOWS, ROOKIE_WINDOWS, Scorer, type GoldEvent, type Grade, type ScoreSummary } from '../game/scorer'
import { midiToName, positionToMidi, STRINGS } from '../music/notes'
import { Fretboard, marksForMidi, type Mark } from '../ui/Fretboard'
import { Highway, type HighwayState } from '../ui/Highway'
import { useCurrentNote } from '../ui/hooks'
import type { Song, SongChart } from './api'
import { deriveDifficulty, type Difficulty } from './difficulty'
import { SettingsPanel } from './SettingsPanel'
import { chunkAt, chunkRanges, goTo, recordPass, startSteps, stepSummary, type Practice, type StepState, type StepSummary } from './stepper'
import type { ArenaSettings } from './SongScreen'
import { SongPlayer } from './player'
import { loopPassOver, tapOffset, type LoopRange } from './sync'
import { LiveMixer } from './LiveMixer'
import { OffsetNudge } from './OffsetNudge'
import './arena.css'

export interface Mix {
  band: number
  guide: number
  duck: boolean
}

interface Props {
  song: Song
  chart: SongChart
  difficulty: Difficulty
  speed: number
  loop: LoopRange | null
  mix: Mix
  /** Hear the tab instead of playing it: a synth bass plays every note over the band, nothing is scored. */
  audition?: boolean
  /** Step-through practice: loop N-bar chunks until each is played cleanly, then move on. */
  practice?: Practice | null
  /** Metronome click during play, on from the start. */
  metronome?: boolean
  /** Where to pick up after a settings change (beats): the chunk holding it, or its bar in a whole-song run. */
  resumeBeat?: number
  /** Settings changed mid-run (⚙ panel): the parent restarts the session with them, from `resumeBeat`. */
  onApply?: (patch: Partial<ArenaSettings>, resumeBeat: number) => void
  onOffset: (offsetSec: number) => void
  onDone: (s: ScoreSummary, avgDelta: number | null) => void
  onQuit: () => void
}

type Feedback = { text: string; cls: string; id: number }

interface Hud {
  score: number
  combo: number
  mult: number
  countdown: number
  pass: number
  lastPass: number | null
  paused: boolean
  status: string | null
  tapHint: number | null
  taps: number
  /** Judged notes left in Overdrive (0 = off). */
  overdrive: number
  /** Step-through progress (null when not stepping). */
  step: { index: number; count: number; name: string; tries: number; clean: number; cleared: boolean } | null
}

const NO_STEP: Hud['step'] = null

/** Seconds of song played before the first note (or loop start), so you can find the groove. */
const LEAD_REAL_SEC = 3

export function ArenaSession({ song, chart, difficulty, speed, loop, mix, audition = false, practice = null, metronome: metronomeAtStart = false, resumeBeat, onApply, onOffset, onDone, onQuit }: Props) {
  const hw = useRef<HighwayState>(null!)
  const ctl = useRef<{
    nudge: (sec: number) => void
    togglePause: () => void
    tap: () => void
    applyTap: () => void
    /** Pauses for the ⚙ panel; returns whether it was running (so closing resumes it). */
    hold: () => boolean
    beatNow: () => number
    chunk: (to: 'prev' | 'next' | 'again') => void
    setMetronome: (on: boolean) => void
  } | null>(null)
  const [panel, setPanel] = useState<{ resume: boolean; beat: number } | null>(null)
  const [metronome, setMetronome] = useState(metronomeAtStart)
  const [done, setDone] = useState<{ summary: StepSummary; names: string[] } | null>(null)
  const playerRef = useRef<SongPlayer | null>(null)
  const [hud, setHud] = useState<Hud>({ score: 0, combo: 0, mult: 1, countdown: 0, pass: 1, lastPass: null, paused: false, status: 'Loading audio…', tapHint: null, taps: 0, overdrive: 0, step: NO_STEP })
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [target, setTarget] = useState<Mark[]>([])
  const [offsetSec, setOffsetSec] = useState(song.offsetSec)
  const [error, setError] = useState<string | null>(null)
  const playing = useCurrentNote()
  const fbId = useRef(0)

  useEffect(() => {
    const ctx = engine.ctx!
    const played = deriveDifficulty(chart, difficulty)
    const bpb = chart.beatsPerBar
    // Step-through chunks (only chunks with notes); a stepping session loops the current chunk.
    const chunks = practice ? chunkRanges(chart.lengthBeats, bpb, practice, played.notes.map((n) => n.t)) : []
    const stepping = chunks.length > 0
    let steps: StepState = startSteps(chunks.length, stepping ? chunkAt(chunks, resumeBeat ?? chunks[0].startBeat) : 0)
    // A whole-song run restarted from the ⚙ panel picks up at the bar it was in.
    const resumeBar = !stepping && !loop && resumeBeat ? Math.floor(resumeBeat / bpb) * bpb : 0
    const looping = stepping || !!loop
    let range = stepping ? chunks[steps.index] : (loop ?? { name: 'Whole song', startBeat: resumeBar, endBeat: chart.lengthBeats })
    let notes = played.notes
    let noteSec: number[] = []
    let noteEndSec: number[] = []
    let gridStart = 0
    let gridSec: number[] = []
    let endSec = 0
    let firstSec = 0
    let beatTimes: number[] = []
    const setRange = (r: { startBeat: number; endBeat: number }) => {
      notes = played.notes.filter((n) => n.t >= r.startBeat && n.t < r.endBeat)
      noteSec = notes.map((n) => beatToSec(chart, n.t))
      noteEndSec = notes.map((n) => beatToSec(chart, n.t + n.dur))
      gridStart = Math.floor(r.startBeat / bpb) * bpb
      gridSec = []
      for (let b = gridStart; b <= Math.ceil(r.endBeat); b++) gridSec.push(beatToSec(chart, b))
      endSec = beatToSec(chart, r.endBeat)
      firstSec = noteSec.length ? noteSec[0] : beatToSec(chart, r.startBeat)
      beatTimes = gridSec.map(() => 0)
    }
    setRange(range)

    // Audition: the synth plays the tab, so the original bass stays out of the way.
    const player = new SongPlayer(ctx, song, speed, { band: mix.band, guide: audition ? 0 : mix.guide })
    const bus = ctx.createGain()
    bus.connect(ctx.destination)
    playerRef.current = player
    const outLat = engine.outputLatency()
    const latency = () => (engine.profile?.latencyMs ?? 0) / 1000
    const vnow = () => engine.now() - outLat
    let offset = song.offsetSec
    const toCtx = (sec: number) => player.clock.toCtx(offset + sec)

    const windows = difficulty === 'rookie' ? ROOKIE_WINDOWS : NORMAL_WINDOWS
    const deltas: number[] = []
    const bursts: HighwayState['bursts'] = []
    const events: NonNullable<HighwayState['events']> = []
    let gold: ReadonlySet<number> = new Set()
    let timed: TimedNote[] = []
    let sc = new Scorer([], windows)
    let pass = 1
    let lastPass: number | null = null
    let paused = false
    let started = false
    let finished = false
    let restartOnResume = false
    let clicks: AudioScheduledSourceNode[] = []
    let taps: number[] = []
    let tapHint: number | null = null
    // Audition: the next note to sound, and the next to mark as played.
    let nextSound = 0
    let nextJudge = 0
    // Metronome during play: the next grid beat to click, and whether it's on.
    let clickOn = metronomeAtStart
    let nextClick = 0

    const retime = () => {
      for (let i = 0; i < timed.length; i++) {
        timed[i].time = toCtx(noteSec[i])
        timed[i].end = toCtx(noteEndSec[i])
      }
      for (let i = 0; i < gridSec.length; i++) beatTimes[i] = toCtx(gridSec[i])
    }

    const say = (text: string, cls: string) => setFeedback({ text, cls, id: ++fbId.current })
    const onGrade = (idx: number, grade: Grade, delta?: number, goldEv?: GoldEvent) => {
      if (grade !== 'miss') bursts.push({ string: timed[idx].string, time: vnow(), grade })
      if (bursts.length > 32) bursts.splice(0, bursts.length - 32)
      if (delta !== undefined) deltas.push(delta)
      if (mix.duck) player.duck(grade === 'miss')
      if (goldEv === 'complete') {
        events.push({ kind: 'riff', time: vnow() })
        if (events.length > 16) events.splice(0, events.length - 16)
        return say('RIFF NAILED! ⚡ OVERDRIVE', 'g-gold g-overdrive')
      }
      if (goldEv === 'broken') return say('riff broken', 'g-miss')
      const timing = delta === undefined || Math.abs(delta) < 0.02 ? '' : delta > 0 ? ' · late' : ' · early'
      if (goldEv === 'hit') return say('GOLD!' + (grade === 'good' ? timing : ''), 'g-gold')
      say(grade === 'miss' ? 'MISS' : grade.toUpperCase() + (grade === 'good' ? timing : ''), `g-${grade}`)
    }

    const cancelClicks = () => {
      for (const c of clicks) c.disconnect()
      clicks = []
    }

    const startPass = () => {
      cancelClicks()
      nextSound = 0
      nextJudge = 0
      nextClick = 0
      timed = notes.map((n, idx) => ({ idx, time: 0, midi: positionToMidi(n.string, n.fret), string: n.string, fret: n.fret }))
      sc = new Scorer(timed, windows)
      // Gold riffs: the same runs every pass (see game/gold.ts).
      const runs = pickGoldRuns(timed.length)
      sc.setGold(runs)
      gold = new Set(runs.flat())
      bursts.length = 0
      events.length = 0
      player.duck(false)
      const leadSong = Math.max(LEAD_REAL_SEC * speed, beatToSec(chart, chart.beatsPerBar))
      const from = looping || resumeBar > 0 ? offset + firstSec - leadSong : Math.min(0, offset + firstSec - leadSong)
      const startAt = player.start(from)
      retime()
      // Count-in clicks only over the silent lead (before the audio itself starts).
      for (let b = -1; b > -16; b--) {
        const t = toCtx(beatToSec(chart, range.startBeat + b))
        if (t >= startAt - 0.01) continue
        if (t < ctx.currentTime + 0.05) break
        const c = engine.click(t, (range.startBeat + b) % bpb === 0, bus)
        if (c) clicks.push(c)
      }
      hw.current = {
        notes: timed,
        grades: sc.grades,
        now: vnow,
        beatTimes,
        beatsPerBar: chart.beatsPerBar,
        showNames: difficulty === 'rookie',
        bursts,
        gold,
        overdrive: () => sc.overdrive > 0,
        events,
      }
    }

    const stepHud = (): Hud['step'] =>
      stepping
        ? { index: steps.index, count: chunks.length, name: chunks[steps.index].name, tries: steps.tries, clean: steps.clean, cleared: steps.took[steps.index] !== null }
        : null

    /** Switches to another chunk in place (no reload) and starts it with a count-in. */
    const moveTo = (index: number) => {
      steps = goTo(steps, index)
      range = chunks[steps.index]
      setRange(range)
      pass = 1
      lastPass = null
      startPass()
    }

    const finishSteps = () => {
      if (finished) return
      finished = true
      cancelAnimationFrame(raf)
      player.pause()
      cancelClicks()
      setDone({ summary: stepSummary(steps), names: chunks.map((c) => c.name) })
    }

    /** A pass of the current chunk ended: count it, and move on once it's cleared. */
    const endStepPass = () => {
      const acc = sc.summary().accuracy
      lastPass = acc
      const r = recordPass(steps, acc, practice!)
      steps = r.state
      if (r.cleared) {
        const name = chunks[steps.index].name
        const last = steps.index + 1 >= chunks.length
        const advance = practice!.autoAdvance || audition
        if (advance && last) return finishSteps()
        if (advance) moveTo(steps.index + 1)
        else {
          pass++
          startPass()
        }
        // After startPass (which clears old events), so the 3D view still sees it.
        events.push({ kind: 'milestone', time: vnow() })
        say(`✓ ${name} cleared!${advance ? '' : last ? ' That was the last one' : ' Press ▶ for the next'}`, 'g-perfect g-cleared')
        return
      }
      pass++
      startPass()
      const clean = acc >= practice!.minAccuracy
      const pct = `${Math.round(acc * 100)}%`
      if (steps.took[steps.index] !== null) say(`${pct} · already cleared, ▶ for the next`, clean ? 'g-good' : 'g-miss')
      else if (clean) say(`${pct} clean! ${practice!.passes - steps.clean} more`, 'g-good')
      else say(`${pct} · need ${Math.round(practice!.minAccuracy * 100)}%`, 'g-miss')
    }

    const offNote = engine.onNote((ev) => {
      if (audition || ev.type !== 'on' || paused || !started) return
      const r = sc.onNote(ev.midi, ev.time - latency())
      if (!r) return
      if (r.kind === 'wrong') {
        say(`You played ${r.played}, needed ${r.needed}`, 'g-wrong')
        if (mix.duck) player.duck(true)
      } else onGrade(r.idx, r.grade, r.delta, r.gold)
    })

    ctl.current = {
      nudge: (sec) => {
        offset = Math.round((offset + sec) * 1000) / 1000
        retime()
        setOffsetSec(offset)
        onOffset(offset)
      },
      togglePause: () => {
        if (!started) return
        paused = !paused
        if (paused) {
          // Mid count-in the clicks are already on the audio clock: drop them and redo the lead on resume.
          if (player.starting) {
            restartOnResume = true
            cancelClicks()
          }
          player.pause()
        } else if (restartOnResume) {
          restartOnResume = false
          startPass()
        } else player.resume()
      },
      tap: () => {
        taps = [...taps.slice(-23), engine.now() - outLat]
        const d = tapOffset(taps, beatTimes)
        // Ctx seconds → song seconds.
        tapHint = d === null ? null : Math.round(d * speed * 1000) / 1000
      },
      applyTap: () => {
        if (tapHint === null) return
        const d = tapHint
        taps = []
        tapHint = null
        ctl.current?.nudge(d)
      },
      hold: () => {
        if (!started || paused || finished) return false
        ctl.current?.togglePause()
        return true
      },
      beatNow: () => {
        if (looping) return range.startBeat
        const songSec = player.clock.toSong(engine.now() - outLat) - offset
        return Math.max(0, Math.min(chart.lengthBeats, secToBeat(chart, songSec)))
      },
      chunk: (to) => {
        if (!stepping || finished || !started) return
        if (paused) {
          paused = false
          restartOnResume = false
        }
        if (to === 'again') {
          steps = { ...steps, clean: 0, tries: 0 }
          pass = 1
          lastPass = null
          startPass()
        } else if (to === 'next' && steps.index + 1 >= chunks.length) finishSteps()
        else moveTo(steps.index + (to === 'next' ? 1 : -1))
      },
      setMetronome: (on) => {
        clickOn = on
      },
    }

    let raf = 0
    let lastTarget = -1
    let lastZero = NaN
    const finish = () => {
      if (finished) return
      finished = true
      cancelAnimationFrame(raf)
      if (audition) return onQuit()
      onDone(sc.summary(), deltas.length ? deltas.reduce((a, b) => a + b, 0) / deltas.length : null)
    }

    const loopFrame = () => {
      raf = requestAnimationFrame(loopFrame)
      const now = engine.now()
      if (!paused) {
        player.sample()
        const zero = player.clock.toCtx(0)
        if (Math.abs(zero - lastZero) > 0.0005) {
          lastZero = zero
          retime()
        }
        if (audition) {
          // Sound each note just ahead of time, and mark it played as it reaches the line.
          while (nextSound < timed.length && timed[nextSound].time < now + 0.15) {
            const n = timed[nextSound++]
            if (n.time >= now - 0.02) pluckBass(ctx, n.midi, n.time, (n.end ?? n.time + 0.3) - n.time, bus)
          }
          while (nextJudge < timed.length && timed[nextJudge].time <= now - outLat) {
            const n = timed[nextJudge++]
            const r = sc.onNote(n.midi, n.time)
            if (r && r.kind === 'judgment') onGrade(r.idx, r.grade, r.delta, r.gold)
          }
        }
        for (const j of sc.tick(now - latency())) onGrade(j.idx, j.grade, undefined, j.gold)
        // Metronome: click each grid beat just ahead of time (bar downbeats accented).
        while (nextClick < beatTimes.length && beatTimes[nextClick] < now + 0.12) {
          const t = beatTimes[nextClick]
          if (clickOn && t > now) {
            const c = engine.click(t, (gridStart + nextClick) % bpb === 0, bus)
            if (c) clicks.push(c)
          }
          nextClick++
        }
      }
      const endAt = toCtx(endSec)
      const over = looping ? loopPassOver(now, latency(), endAt, windows.good) : now - outLat > endAt + 2
      if (!paused && over) {
        if (stepping) endStepPass()
        else if (loop) {
          lastPass = sc.summary().accuracy
          pass++
          startPass()
        } else finish()
      }
      if (finished) return
      if (!looping && player.band.ended) finish()
      const firstAt = timed.length ? timed[0].time : endAt
      const toFirst = firstAt - (now - outLat)
      setHud({
        score: sc.score,
        combo: sc.combo,
        mult: sc.multiplier(),
        countdown: toFirst > 0 && toFirst < 3.5 && sc.grades[0] === null ? Math.ceil(toFirst) : 0,
        pass,
        lastPass,
        paused,
        status: null,
        tapHint,
        taps: taps.length,
        overdrive: sc.overdrive,
        step: stepHud(),
      })
      const nextIdx = sc.grades.findIndex((g) => g === null)
      if (nextIdx !== lastTarget) {
        lastTarget = nextIdx
        const n = timed[nextIdx]
        setTarget(n ? [{ string: n.string, fret: n.fret, kind: 'target', label: String(n.fret) }] : [])
      }
    }

    let alive = true
    player
      .load()
      .then(() => {
        if (!alive) return
        started = true
        startPass()
        raf = requestAnimationFrame(loopFrame)
      })
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)))

    const onKey = (ev: KeyboardEvent) => {
      if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLSelectElement) return
      if (ev.code === 'KeyT') ctl.current?.tap()
      else if (ev.code === 'KeyP' || ev.code === 'Space') {
        ev.preventDefault()
        ctl.current?.togglePause()
      } else if (ev.code === 'KeyS') openPanelRef.current()
      else if (stepping && ev.code === 'BracketLeft') ctl.current?.chunk('prev')
      else if (stepping && ev.code === 'BracketRight') ctl.current?.chunk('next')
      else if (stepping && ev.code === 'KeyR') ctl.current?.chunk('again')
    }
    window.addEventListener('keydown', onKey)

    return () => {
      alive = false
      cancelAnimationFrame(raf)
      window.removeEventListener('keydown', onKey)
      offNote()
      player.dispose()
      playerRef.current = null
      bus.disconnect()
      ctl.current = null
    }
    // A session runs once per mount; the parent remounts with a new key to retry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const openPanel = () => {
    if (panel || done || !onApply) return
    const c = ctl.current
    if (!c) return
    const beat = c.beatNow()
    setPanel({ resume: c.hold(), beat })
  }
  const openPanelRef = useRef(openPanel)
  openPanelRef.current = openPanel
  const closePanel = () => {
    if (panel?.resume) ctl.current?.togglePause()
    setPanel(null)
  }

  const marks: Mark[] = [...target, ...marksForMidi(playing, 'played').slice(0, 2)]
  const guideAvailable = song.stems.includes('bass')

  if (error) {
    return (
      <div className="screen">
        <p className="warn">{error}</p>
        <div className="row center">
          <button className="primary" onClick={onQuit}>Back</button>
        </div>
      </div>
    )
  }

  return (
    <div className="screen play arena-play">
      <div className="hud">
        <button className="ghost" onClick={onQuit} title="Quit">✕</button>
        <button className="ghost" onClick={() => ctl.current?.togglePause()} title="Pause (P)">{hud.paused ? '▶' : '❚❚'}</button>
        {onApply && (
          <button className="ghost" onClick={openPanel} title="Settings: tempo, difficulty, practice in chunks (S)">⚙</button>
        )}
        <div className="hud-title">
          {audition && <span className="arena-loop-tag">👂 Audition: hearing the tab, not scoring</span>}
          {song.title}
          {hud.step && (
            <span className="arena-loop-tag arena-step">
              <button className="ghost small" onClick={() => ctl.current?.chunk('prev')} disabled={hud.step.index === 0} title="Previous chunk ([)">◀</button>
              <button className="ghost small" onClick={() => ctl.current?.chunk('again')} title="Restart this chunk (R)">⟳</button>
              <button className="ghost small" onClick={() => ctl.current?.chunk('next')} title="Skip to the next chunk (])">▶</button>
              Chunk {hud.step.index + 1}/{hud.step.count} · {hud.step.name.toLowerCase()} · pass {hud.step.tries + 1}
              {practice && (hud.step.cleared ? ' · ✓ cleared' : ` · need ${Math.round(practice.minAccuracy * 100)}%${practice.passes > 1 ? ` ×${practice.passes - hud.step.clean}` : ''}`)}
              {hud.lastPass !== null && ` · last ${Math.round(hud.lastPass * 100)}%`}
            </span>
          )}
          {!hud.step && loop && (
            <span className="arena-loop-tag">
              ⟳ {loop.name} · pass {hud.pass}
              {hud.lastPass !== null && ` · last ${Math.round(hud.lastPass * 100)}%`}
            </span>
          )}
        </div>
        <div className="hud-score">{hud.score.toLocaleString()}</div>
        <div className={`hud-combo ${hud.mult > 1 ? 'hot' : ''}`}>
          {hud.combo} combo {hud.mult > 1 && <b>×{hud.mult}</b>}
        </div>
        {hud.overdrive > 0 && (
          <div className="hud-overdrive" title={`${hud.overdrive} notes of double score left`}>
            ⚡ OVERDRIVE ×2 <span className="small">{hud.overdrive}</span>
          </div>
        )}
      </div>
      <div className="stage">
        <Highway state={hw} />
        {hud.status && <div className="countin arena-status">{hud.status}</div>}
        {hud.countdown > 0 && <div className="countin">{hud.countdown}</div>}
        {hud.paused && !panel && <div className="countin arena-status">Paused</div>}
        {panel && onApply && (
          <SettingsPanel
            chart={chart}
            settings={{ difficulty, speed, practice }}
            currentBeat={panel.beat}
            metronome={metronome}
            onMetronome={(on) => {
              setMetronome(on)
              ctl.current?.setMetronome(on)
            }}
            onClose={closePanel}
            onApply={(patch) => {
              setPanel(null)
              // A new practice start bar means start there; otherwise pick up where we are.
              const at = patch.practice && patch.practice.startBar !== practice?.startBar ? (patch.practice.startBar - 1) * chart.beatsPerBar : panel.beat
              onApply(patch, at)
            }}
          />
        )}
        {done && (
          <div className="arena-panel arena-done">
            <h2>🤘 Song stepped through!</h2>
            <p>
              Cleared {done.summary.cleared} of {done.summary.chunks} chunks.
            </p>
            {done.summary.hardest.length > 0 && (
              <p className="muted small">
                Took the most passes: {done.summary.hardest.map((i) => `${done.names[i]} (${done.summary.took[i]})`).join(', ')}
              </p>
            )}
            <div className="arena-done-grid">
              {done.summary.took.map((t, i) => (
                <span key={i} className={t === null ? 'skipped' : t > 1 ? 'hard' : 'easy'} title={`${done.names[i]}: ${t === null ? 'skipped' : `${t} pass${t > 1 ? 'es' : ''}`}`}>
                  {t ?? '–'}
                </span>
              ))}
            </div>
            <div className="row center">
              <button className="primary" onClick={onQuit}>Back to the song</button>
            </div>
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
      <div className="arena-controls">
        <LiveMixer mix={mix} player={playerRef} guideAvailable={guideAvailable} />
        <OffsetNudge offsetSec={offsetSec} onNudge={(d) => ctl.current?.nudge(d)} />
        <div className="row arena-tap">
          <button onClick={() => ctl.current?.tap()} title="Tap on every beat you hear (T)">Tap beat (T)</button>
          {hud.tapHint !== null ? (
            <button className="primary" onClick={() => ctl.current?.applyTap()}>
              Apply {hud.tapHint > 0 ? '+' : ''}
              {Math.round(hud.tapHint * 1000)} ms
            </button>
          ) : (
            <span className="muted small">{hud.taps ? `${hud.taps} taps…` : 'tap along to sync'}</span>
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
