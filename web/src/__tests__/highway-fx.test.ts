import { describe, expect, it } from 'vitest'
import type { TimedNote } from '../game/chart'
import type { Grade } from '../game/scorer'
import { parseNotation, timeChart } from '../game/chart'
import { HighwayFx, TIERS } from '../ui/highwayFx'

const notes = (n: number): TimedNote[] =>
  Array.from({ length: n }, (_, idx) => ({ idx, time: idx, midi: 40, string: (idx % 4) as 0 | 1 | 2 | 3, fret: 2 }))

describe('highway effects', () => {
  it('counts the combo from new grades only, and reaches the first tier', () => {
    const fx = new HighwayFx()
    const ns = notes(12)
    const grades: (Grade | null)[] = ns.map(() => null)
    expect(fx.sync(ns, grades, 0)).toEqual([])
    for (let i = 0; i < TIERS[0].combo; i++) grades[i] = 'perfect'
    const events = fx.sync(ns, grades, 1)
    expect(events).toHaveLength(TIERS[0].combo)
    expect(fx.combo).toBe(TIERS[0].combo)
    expect(fx.tier).toBe(0)
    expect(fx.tierAt).toBe(1)
    expect(fx.sync(ns, grades, 2)).toEqual([]) // nothing new
  })

  it('a miss breaks the combo, drops the tier and dulls that string', () => {
    const fx = new HighwayFx()
    const ns = notes(12)
    const grades: (Grade | null)[] = ns.map(() => null)
    fx.sync(ns, grades, 0)
    for (let i = 0; i < 11; i++) grades[i] = 'good'
    fx.sync(ns, grades, 1)
    grades[11] = 'miss'
    const [e] = fx.sync(ns, grades, 2)
    expect(e.kind).toBe('miss')
    expect(fx.combo).toBe(0)
    expect(fx.tier).toBe(-1)
    expect(fx.dull[ns[11].string]).toBe(1)
    expect(fx.broke).toBe(1)
  })

  it('a new grades array (restart or next pass) starts over without replaying old hits', () => {
    const fx = new HighwayFx()
    const ns = notes(4)
    const grades: (Grade | null)[] = [null, null, null, null]
    fx.sync(ns, grades, 0)
    grades[0] = grades[1] = 'perfect'
    fx.sync(ns, grades, 1)
    expect(fx.combo).toBe(2)
    expect(fx.sync(ns, ['perfect', 'perfect', 'perfect', null], 2)).toEqual([])
    expect(fx.combo).toBe(0)
  })

  it('sparks fall and die out', () => {
    const fx = new HighwayFx()
    fx.burst(100, 100, '#ff0000', 20, 300)
    expect(fx.sparks).toHaveLength(20)
    for (let i = 0; i < 60; i++) fx.step(0.02, 500)
    expect(fx.sparks).toHaveLength(0)
  })
})

describe('note ends', () => {
  it('timed notes end when their duration runs out', () => {
    const chart = { id: 't', title: 't', bpm: 60, beatsPerBar: 4, ...parseNotation('E0*2 A3') }
    const [a, b] = timeChart(chart, 10, 60, 0)
    expect(a.end! - a.time).toBeCloseTo(2)
    expect(b.end! - b.time).toBeCloseTo(1)
  })
})
