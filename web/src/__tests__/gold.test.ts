import { describe, expect, it } from 'vitest'
import type { TimedNote } from '../game/chart'
import { fireworkOnBeat, OVERDRIVE_NOTES, pickGoldRuns } from '../game/gold'
import { Scorer } from '../game/scorer'

describe('pickGoldRuns', () => {
  it('starts after note 16, repeats every 32 notes, lengths 4-6, never overlapping', () => {
    const runs = pickGoldRuns(120)
    expect(runs.map((r) => r[0])).toEqual([16, 48, 80, 112])
    expect(runs.map((r) => r.length)).toEqual([4, 5, 6, 4])
    for (const r of runs) for (let i = 1; i < r.length; i++) expect(r[i]).toBe(r[i - 1] + 1)
  })

  it('has nothing for a short chart and drops a run that does not fit', () => {
    expect(pickGoldRuns(18)).toEqual([])
    expect(pickGoldRuns(20)).toEqual([[16, 17, 18, 19]])
    expect(pickGoldRuns(52).length).toBe(1)
  })

  it('is the same every time', () => {
    expect(pickGoldRuns(300)).toEqual(pickGoldRuns(300))
  })
})

describe('fireworkOnBeat', () => {
  it('fires every 8 bars only while on fire', () => {
    expect(fireworkOnBeat(32, 4, 12)).toBe(true)
    expect(fireworkOnBeat(64, 4, 40)).toBe(true)
    expect(fireworkOnBeat(33, 4, 12)).toBe(false)
    expect(fireworkOnBeat(32, 4, 9)).toBe(false)
    expect(fireworkOnBeat(0, 4, 50)).toBe(false)
  })
})

function notes(n: number): TimedNote[] {
  return Array.from({ length: n }, (_, idx) => ({ idx, time: idx, midi: 40, string: 0, fret: 0 }))
}

describe('Scorer gold riffs', () => {
  it('scores exactly as before when no gold is set', () => {
    const sc = new Scorer(notes(3))
    for (let i = 0; i < 3; i++) {
      const j = sc.onNote(40, i)
      expect(j).toMatchObject({ grade: 'perfect' })
      expect(j).not.toHaveProperty('gold')
    }
    expect(sc.score).toBe(300)
    expect(sc.overdrive).toBe(0)
  })

  it('doubles gold notes and starts Overdrive when the whole riff is hit', () => {
    const sc = new Scorer(notes(30))
    sc.setGold([[1, 2, 3, 4]])
    expect(sc.onNote(40, 0)).not.toHaveProperty('gold')
    expect(sc.score).toBe(100)
    expect(sc.onNote(40, 1)).toMatchObject({ gold: 'hit' })
    expect(sc.score).toBe(300)
    sc.onNote(40, 2)
    sc.onNote(40, 3)
    expect(sc.onNote(40, 4)).toMatchObject({ gold: 'complete' })
    expect(sc.overdrive).toBe(OVERDRIVE_NOTES)
    const before = sc.score
    sc.onNote(40, 5) // combo 6, multiplier 1, overdrive ×2
    expect(sc.score - before).toBe(200)
    expect(sc.overdrive).toBe(OVERDRIVE_NOTES - 1)
  })

  it('Overdrive runs out after its notes', () => {
    const sc = new Scorer(notes(40))
    sc.setGold([[0]])
    sc.onNote(40, 0)
    for (let i = 1; i <= OVERDRIVE_NOTES; i++) sc.onNote(40, i)
    expect(sc.overdrive).toBe(0)
  })

  it('a miss breaks the riff: no Overdrive, but other gold notes still score double', () => {
    const sc = new Scorer(notes(10))
    sc.setGold([[1, 2, 3]])
    sc.onNote(40, 0)
    sc.onNote(40, 1)
    expect(sc.tick(2.5)).toEqual([expect.objectContaining({ idx: 2, grade: 'miss', gold: 'broken' })])
    const before = sc.score
    expect(sc.onNote(40, 3)).toMatchObject({ gold: 'hit' })
    expect(sc.score - before).toBe(200)
    expect(sc.overdrive).toBe(0)
  })
})
