import { describe, expect, it } from 'vitest'
import { Scorer } from '../game/scorer'
import { positionToMidi } from '../music/notes'
import { BEATS, Coach, spreadMs, type BarPlan } from '../gym/coach'
import { DRILLS, DrillStream, positionFor } from '../gym/drills'
import { recordStretch, startLevel, loadGym } from '../gym/store'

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

describe('coach', () => {
  it('rotates drills each phrase with play, play, variant, burst and a rest bar every 8', () => {
    const c = new Coach({ drills: ['spider', 'swaps', 'octaves'], start: { bpm: 60, density: 2 } })
    const bars = Array.from({ length: 18 }, () => c.next())
    expect(bars.slice(0, 9).map((b) => b.kind)).toEqual(['play', 'play', 'variant', 'burst', 'play', 'play', 'variant', 'burst', 'rest'])
    expect(bars[0].drill).toBe('spider')
    expect(bars[4].drill).toBe('swaps')
    expect(bars[9].drill).toBe('octaves')
    expect(bars[8].notes).toHaveLength(0)
  })

  it('fills each bar exactly, inside its 4 beats', () => {
    const c = new Coach({ drills: ['spider'], start: { bpm: 60, density: 4 } })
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

  it('speeds up after clean phrases', () => {
    const c = new Coach({ drills: ['spider'], start: { bpm: 60, density: 2 } })
    for (let i = 0; i < 4; i++) c.report(perfectBar(c.next()))
    c.next() // next phrase starts: decides
    expect(c.level.bpm).toBe(63)
    expect(c.peak).toEqual({ bpm: 60, density: 2 })
  })

  it('slows down after a sloppy phrase', () => {
    const c = new Coach({ drills: ['spider'], start: { bpm: 80, density: 2 } })
    for (let i = 0; i < 4; i++) c.report(sloppyBar(c.next()))
    c.next()
    expect(c.level.bpm).toBe(75)
  })

  it('holds the tempo when the notes are right but the timing is uneven', () => {
    const c = new Coach({ drills: ['spider'], start: { bpm: 80, density: 2 } })
    for (let i = 0; i < 4; i++) {
      const p = c.next()
      c.report({ bar: p.index, hits: p.notes.length, total: p.notes.length, offsets: p.notes.map((_, j) => (j % 2 ? 0.08 : -0.08)) })
    }
    c.next()
    expect(c.level.bpm).toBe(80)
    expect(c.news).toMatch(/timing/i)
  })

  it('gets busier past the threshold, with a lower tempo', () => {
    const c = new Coach({ drills: ['spider'], start: { bpm: 102, density: 2 } })
    for (let i = 0; i < 4; i++) c.report(perfectBar(c.next()))
    c.next()
    expect(c.level.density).toBe(3)
    expect(c.level.bpm).toBeLessThan(80)
  })

  it('measures timing spread', () => {
    expect(spreadMs([0.01, -0.01, 0.01, -0.01])).toBeCloseTo(10)
    expect(spreadMs([0.01])).toBeNull()
  })
})

describe('gym records', () => {
  it('start a little under the last peak', () => {
    const r = loadGym()
    expect(startLevel(r)).toEqual({ density: 2, bpm: 60 })
    const after = recordStretch(r, { seconds: 300, peak: { bpm: 90, density: 2 }, maxCombo: 40 }, '2026-12-12')
    expect(startLevel(after)).toEqual({ density: 2, bpm: 81 })
    expect(after.days['2026-12-12'].seconds).toBe(300)
    expect(after.best).toEqual({ bpm: 90, density: 2 })
    const again = recordStretch(after, { seconds: 100, peak: { bpm: 70, density: 2 }, maxCombo: 10 }, '2026-12-12')
    expect(again.days['2026-12-12'].seconds).toBe(400)
    expect(again.best).toEqual({ bpm: 90, density: 2 })
    expect(again.bestCombo).toBe(40)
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
