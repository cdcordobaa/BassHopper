import { describe, expect, it } from 'vitest'
import { chunkAt, chunkRanges, cleanPractice, defaultPractice, goTo, recordPass, startSteps, stepSummary } from '../arena/stepper'

describe('chunkRanges', () => {
  const notesEveryBeat = Array.from({ length: 40 }, (_, i) => i)

  it('cuts the song into N-bar chunks from the start bar, last one shorter', () => {
    const c = chunkRanges(40, 4, { bars: 4, startBar: 1 }, notesEveryBeat)
    expect(c.map((r) => [r.startBeat, r.endBeat])).toEqual([[0, 16], [16, 32], [32, 40]])
    expect(c.map((r) => r.name)).toEqual(['Bars 1–4', 'Bars 5–8', 'Bars 9–10'])
  })

  it('starts at a later bar and names single bars', () => {
    const c = chunkRanges(16, 4, { bars: 1, startBar: 3 }, notesEveryBeat)
    expect(c.map((r) => r.name)).toEqual(['Bar 3', 'Bar 4'])
    expect(c[0].startBeat).toBe(8)
  })

  it('skips chunks with nothing to play', () => {
    const c = chunkRanges(32, 4, { bars: 2, startBar: 1 }, [9, 10, 30])
    expect(c.map((r) => r.name)).toEqual(['Bars 3–4', 'Bars 7–8'])
    expect(chunkAt(c, 0)).toBe(0)
    expect(chunkAt(c, 20)).toBe(1)
    expect(chunkAt(c, 99)).toBe(1)
  })
})

describe('practice settings', () => {
  it('defaults to 4 bars, one pass, 80% on Rookie and 90% above', () => {
    expect(defaultPractice('rookie')).toMatchObject({ bars: 4, passes: 1, minAccuracy: 0.8, autoAdvance: true })
    expect(defaultPractice('groove').minAccuracy).toBe(0.9)
  })

  it('clamps junk', () => {
    expect(cleanPractice({ bars: 40, passes: 0, minAccuracy: NaN, startBar: 999, autoAdvance: false }, 50)).toEqual({ bars: 16, passes: 1, minAccuracy: 0.9, startBar: 50, autoAdvance: false })
  })
})

describe('stepping', () => {
  const rule = { passes: 2, minAccuracy: 0.9 }

  it('clears a chunk after enough clean passes, counting all tries', () => {
    let s = startSteps(3)
    let r = recordPass(s, 0.5, rule)
    expect(r.cleared).toBe(false)
    r = recordPass(r.state, 0.95, rule)
    expect(r.cleared).toBe(false)
    r = recordPass(r.state, 0.9, rule)
    expect(r.cleared).toBe(true)
    expect(r.state.took).toEqual([3, null, null])
    // Further passes on a cleared chunk don't clear it again.
    expect(recordPass(r.state, 1, rule).cleared).toBe(false)
    s = goTo(r.state, 1)
    expect(s).toMatchObject({ index: 1, clean: 0, tries: 0 })
    expect(goTo(s, 9).index).toBe(2)
    expect(goTo(s, -1).index).toBe(0)
  })

  it('summarises cleared chunks and the hardest ones', () => {
    const s = { index: 3, clean: 0, tries: 0, took: [1, 4, null, 2] }
    expect(stepSummary(s)).toEqual({ chunks: 4, cleared: 3, took: [1, 4, null, 2], hardest: [1, 3] })
  })
})
