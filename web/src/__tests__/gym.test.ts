import { describe, expect, it } from 'vitest'
import { Scorer } from '../game/scorer'
import { positionToMidi } from '../music/notes'
import { BEATS, Coach, freeStage, spreadMs, STAGES, XP_TO_PASS, type BarPlan, type BarResult, type Density } from '../gym/coach'
import { checkGoals, pickGoals } from '../gym/goals'
import { DRILLS, DrillStream, positionFor, type DrillId } from '../gym/drills'
import { freeStartBpm, loadGym, recordStretch, startPoint, streak } from '../gym/store'

const perfectBar = (p: BarPlan) => ({ bar: p.index, hits: p.notes.length, total: p.notes.length, offsets: p.notes.map((_, i) => (i % 2 ? 0.004 : -0.004)) })
const sloppyBar = (p: BarPlan) => ({ bar: p.index, hits: Math.floor(p.notes.length * 0.4), total: p.notes.length, offsets: [] })

describe('drills', () => {
  it('stay on the neck at every position they can be played at', () => {
    for (const d of DRILLS) {
      for (let p = d.minPos; p <= d.maxPos; p++) {
        for (let v = 0; v < 8; v++) {
          for (const n of d.cycle(p, v)) {
            expect(n.fret, `${d.id} p${p}`).toBeGreaterThanOrEqual(0)
            expect(n.fret, `${d.id} p${p}`).toBeLessThanOrEqual(15)
            expect([0, 1, 2, 3]).toContain(n.string)
          }
        }
      }
    }
  })

  it('spread appearances around the neck within range', () => {
    for (const d of DRILLS) {
      const spots = new Set(Array.from({ length: 6 }, (_, i) => positionFor(d, i)))
      expect(spots.size).toBeGreaterThan(2)
      for (const s of spots) expect(s >= d.minPos && s <= d.maxPos).toBe(true)
    }
  })

  it('a stream continues where the last bar stopped', () => {
    const d = DRILLS[0]
    const s = new DrillStream(d, 1, 0)
    const all = [...s.take(5), ...s.take(40)]
    const cycle = d.cycle(1, 0)
    all.forEach((n, i) => expect(n).toEqual(cycle[i % cycle.length]))
  })
})

const free = (drills: DrillId[], bpm: number, density: Density = 2) => ({ stages: [freeStage(drills, density)], bpm })
const phrase = (c: Coach, bar: (p: BarPlan) => BarResult) => {
  for (let i = 0; i < 4; i++) c.report(bar(c.next()))
  // rest bars are skipped by the coach's own reporting; the next phrase decides
}

describe('coach', () => {
  it('rotates drills each phrase with play, play, variant, burst and a rest bar every 8', () => {
    const c = new Coach(free(['spider', 'swaps', 'octaves'], 60))
    const bars = Array.from({ length: 18 }, () => c.next())
    expect(bars.slice(0, 9).map((b) => b.kind)).toEqual(['play', 'play', 'variant', 'burst', 'play', 'play', 'variant', 'burst', 'rest'])
    expect(bars[0].drill).toBe('spider')
    expect(bars[4].drill).toBe('swaps')
    expect(bars[9].drill).toBe('octaves')
    expect(bars[8].notes).toHaveLength(0)
  })

  it('fills each bar exactly, inside its 4 beats', () => {
    const c = new Coach(free(['spider'], 60, 4))
    for (let i = 0; i < 9; i++) {
      const b = c.next()
      for (const n of b.notes) {
        expect(n.t).toBeGreaterThanOrEqual(0)
        expect(n.t + n.dur).toBeLessThanOrEqual(BEATS + 1e-9)
      }
      if (b.kind === 'play') expect(b.notes).toHaveLength(16)
      if (b.kind === 'variant') expect(b.notes).toHaveLength(8)
    }
  })

  it('starts the ladder gently: one string, quarter notes, no rhythm tricks', () => {
    const c = new Coach()
    const bars = Array.from({ length: 9 }, () => c.next())
    expect(c.current.name).toBe('First steps')
    expect(bars.every((b) => b.kind === 'play' || b.kind === 'rest')).toBe(true)
    expect(bars[0].notes).toHaveLength(4)
    expect(new Set(bars[0].notes.map((n) => n.string)).size).toBe(1)
    expect(bars[0].bpm).toBe(60)
  })

  it('each stage adds something and stages get harder', () => {
    for (let i = 1; i < STAGES.length; i++) {
      const a = STAGES[i - 1]
      const b = STAGES[i]
      const harder =
        b.density > a.density || b.drills.some((d) => !a.drills.includes(d)) || (b.variant && !a.variant) ||
        (b.burst && !a.burst) || b.frets[1] - b.frets[0] > a.frets[1] - a.frets[0] || b.bpm[1] > a.bpm[1]
      expect(harder, b.name).toBe(true)
    }
  })

  it('speeds up after clean phrases', () => {
    const c = new Coach(free(['spider'], 60))
    phrase(c, perfectBar)
    c.next()
    expect(c.level.bpm).toBe(63)
    expect(c.peak).toEqual({ bpm: 60, density: 2 })
  })

  it('creeps up after nearly clean phrases', () => {
    const c = new Coach(free(['spider'], 60))
    phrase(c, (p) => ({ ...perfectBar(p), hits: Math.ceil(p.notes.length * 0.85) }))
    c.next()
    expect(c.level.bpm).toBe(61)
  })

  it('slows down after a sloppy phrase', () => {
    const c = new Coach(free(['spider'], 80))
    phrase(c, sloppyBar)
    c.next()
    expect(c.level.bpm).toBe(75)
  })

  it('holds the tempo when the notes are right but the timing is uneven', () => {
    const c = new Coach(free(['spider'], 80))
    phrase(c, (p) => ({ bar: p.index, hits: p.notes.length, total: p.notes.length, offsets: p.notes.map((_, j) => (j % 2 ? 0.08 : -0.08)) }))
    c.next()
    expect(c.level.bpm).toBe(80)
    expect(c.news).toMatch(/timing/i)
  })

  it('unlocks the next stage after a clean phrase at the target tempo', () => {
    const c = new Coach({ stage: 0, bpm: STAGES[0].bpm[1] })
    phrase(c, perfectBar)
    c.next()
    expect(c.stage).toBe(1)
    expect(c.level.bpm).toBe(STAGES[1].bpm[0])
    expect(c.news).toMatch(/Unlocked: Two strings/)
  })

  it('does not pass the target tempo without unlocking', () => {
    const c = new Coach({ stage: 0, bpm: STAGES[0].bpm[1] - 1 })
    phrase(c, perfectBar)
    c.next()
    expect(c.stage).toBe(0)
    expect(c.level.bpm).toBe(STAGES[0].bpm[1])
  })

  it('steps back a stage when struggling well below its starting tempo', () => {
    const c = new Coach({ stage: 3, bpm: STAGES[3].bpm[0] - 6 })
    phrase(c, sloppyBar)
    c.next()
    expect(c.stage).toBe(2)
    expect(c.level.density).toBe(STAGES[2].density)
    expect(c.topStage).toBe(3)
  })

  it('measures timing spread', () => {
    expect(spreadMs([0.01, -0.01, 0.01, -0.01])).toBeCloseTo(10)
    expect(spreadMs([0.01])).toBeNull()
  })
})

describe('gym records', () => {
  it('pick up on your stage, a little under where you left off', () => {
    const r = loadGym()
    expect(startPoint(r)).toEqual({ stage: 0, bpm: 60 })
    const after = recordStretch(r, { seconds: 300, peak: { bpm: 70, density: 1 }, maxCombo: 40, ladder: { stage: 2, bpm: 90, top: 2 } }, '2026-12-12')
    expect(startPoint(after)).toEqual({ stage: 2, bpm: 83 })
    expect(after.topStage).toBe(2)
    expect(after.days['2026-12-12'].seconds).toBe(300)
    const again = recordStretch(after, { seconds: 100, peak: null, maxCombo: 10, ladder: { stage: 1, bpm: 60, top: 1 } }, '2026-12-12')
    expect(again.days['2026-12-12'].seconds).toBe(400)
    expect(startPoint(again)).toEqual({ stage: 1, bpm: 60 })
    expect(again.topStage).toBe(2)
    expect(again.bestCombo).toBe(40)
  })

  it('free mode starts under its last peak', () => {
    const r = recordStretch(loadGym(), { seconds: 60, peak: { bpm: 90, density: 2 }, maxCombo: 5 })
    expect(freeStartBpm(r)).toBe(81)
  })
})

describe('scorer on an endless chart', () => {
  it('scores notes appended after it was created', () => {
    const note = (idx: number, time: number) => ({ idx, time, midi: positionToMidi(0, 3), string: 0 as const, fret: 3 })
    const notes = [note(0, 1)]
    const sc = new Scorer(notes)
    expect(sc.onNote(positionToMidi(0, 3), 1.01)?.kind).toBe('judgment')
    sc.append([note(1, 2), note(2, 3)])
    expect(sc.grades).toHaveLength(3)
    expect(sc.nextUnjudged()?.idx).toBe(1)
    expect(sc.tick(2.5)).toHaveLength(1)
    const r = sc.onNote(positionToMidi(0, 3), 3.0)
    expect(r && r.kind === 'judgment' && r.idx).toBe(2)
  })
})

const okBar = (p: BarPlan) => ({ bar: p.index, hits: Math.ceil(p.notes.length * 0.75), total: p.notes.length, offsets: [] })
const okayBar = (rate: number) => (p: BarPlan) => ({ bar: p.index, hits: Math.round(p.notes.length * rate), total: p.notes.length, offsets: [] })

describe('variety and kinder progress', () => {
  it('shuffles the stage exercises without repeating one twice in a row', () => {
    const c = new Coach({ stage: 1, seed: 7 })
    const drills: string[] = []
    for (let i = 0; i < 9 * 8; i++) {
      const b = c.next()
      if (b.kind !== 'rest' && b.index % 9 % 4 === 0) drills.push(b.drill)
    }
    expect(new Set(drills).size).toBeGreaterThanOrEqual(4)
    for (let i = 1; i < drills.length; i++) expect(drills[i]).not.toBe(drills[i - 1])
  })

  it('mixes in older exercises and sneak peeks after staying on a stage a while', () => {
    const c = new Coach({ stage: 3, seed: 3 })
    const bars: BarPlan[] = []
    // 60%: not climbing, not sloppy enough to ease off on the gentle judge.
    for (let i = 0; i < 9 * 12; i++) {
      const b = c.next()
      bars.push(b)
      if (b.kind !== 'rest') c.report(okayBar(0.6)(b))
    }
    expect(bars.some((b) => b.review)).toBe(true)
    expect(bars.some((b) => b.peek)).toBe(true)
    const peek = bars.find((b) => b.peek)!
    expect(STAGES[3].drills).not.toContain(peek.drill)
    expect(STAGES[4].drills).toContain(peek.drill)
  })

  it('judges the early stages gently: 80% with loose timing is clean', () => {
    const c = new Coach({ stage: 0, bpm: 60 })
    phrase(c, (p) => ({ bar: p.index, hits: Math.ceil(p.notes.length * 0.8), total: p.notes.length, offsets: p.notes.map((_, i) => (i % 2 ? 0.05 : -0.05)) }))
    c.next()
    expect(c.level.bpm).toBe(63)
  })

  it('moves you up a stage by filling the XP meter, even without speeding up', () => {
    const c = new Coach({ stage: 0, bpm: 60, seed: 1 })
    for (let i = 0; i < 9 * 20 && c.stage === 0; i++) {
      const b = c.next()
      if (b.kind !== 'rest') c.report(okBar(b))
    }
    expect(c.stage).toBe(1)
    expect(c.news).toMatch(/Earned by practice/)
  })

  it('starts with banked XP and reports progress by the further route', () => {
    const c = new Coach({ stage: 2, xp: [0, 0, XP_TO_PASS / 2] })
    expect(c.xpProgress).toBe(0.5)
    expect(c.progress).toBe(0.5)
  })

  it('a rough sneak peek never slows you down', () => {
    const c = new Coach({ stage: 3, bpm: 60, seed: 3 })
    let bpmBeforePeek: number | null = null
    for (let i = 0; i < 9 * 14; i++) {
      const b = c.next()
      if (b.peek && bpmBeforePeek === null) bpmBeforePeek = b.bpm
      if (b.kind !== 'rest') c.report(b.peek ? sloppyBar(b) : okayBar(0.6)(b))
    }
    expect(bpmBeforePeek).not.toBeNull()
    expect(c.stage).toBe(3)
  })
})

describe('goals and streaks', () => {
  it('picks three different goals and ticks them off', () => {
    const goals = pickGoals(5, 0)
    expect(goals).toHaveLength(3)
    expect(new Set(goals.map((g) => g.key)).size).toBe(3)
    const done = checkGoals(goals, { okPhrases: 99, combo: 99, seconds: 9999, moves: 99 })
    expect(done).toHaveLength(3)
    expect(checkGoals(goals, { okPhrases: 99, combo: 99, seconds: 9999, moves: 99 })).toHaveLength(0)
  })

  it('counts days in a row', () => {
    let r = loadGym()
    for (const d of ['2026-12-10', '2026-12-11', '2026-12-12']) r = recordStretch(r, { seconds: 120, peak: null, maxCombo: 0 }, d)
    expect(streak(r, new Date('2026-12-12T12:00'))).toBe(3)
    expect(streak(r, new Date('2026-12-13T12:00'))).toBe(3)
    expect(streak(r, new Date('2026-12-14T12:00'))).toBe(0)
  })

  it('saves XP with the ladder position', () => {
    const r = recordStretch(loadGym(), { seconds: 60, peak: null, maxCombo: 0, ladder: { stage: 1, bpm: 70, top: 1, xp: [30, 12] } })
    expect(r.stageXp).toEqual([30, 12])
  })
})
