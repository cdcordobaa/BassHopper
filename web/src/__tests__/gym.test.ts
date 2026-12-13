import { describe, expect, it } from 'vitest'
import { Scorer } from '../game/scorer'
import { positionToMidi } from '../music/notes'
import { BEATS, Coach, freeStage, spreadMs, STAGES, type BarPlan, type BarResult, type Density } from '../gym/coach'
import { DRILLS, DrillStream, positionFor, type DrillId } from '../gym/drills'
import { freeStartBpm, loadGym, recordStretch, startPoint } from '../gym/store'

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
