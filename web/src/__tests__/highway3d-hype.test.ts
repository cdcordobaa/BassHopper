import { describe, expect, it } from 'vitest'
import { heatFor, milestoneCrossed, milestoneName } from '../ui/highway3dHype'

describe('3D highway hype', () => {
  it('heat is off below combo 10 and full at 100', () => {
    expect(heatFor(0)).toBe(0)
    expect(heatFor(9)).toBe(0)
    expect(heatFor(10)).toBeCloseTo(0.15)
    expect(heatFor(55)).toBeGreaterThan(heatFor(30))
    expect(heatFor(100)).toBe(1)
    expect(heatFor(400)).toBe(1)
  })

  it('finds milestones crossed between frames', () => {
    expect(milestoneCrossed(23, 24)).toBeNull()
    expect(milestoneCrossed(24, 25)).toBe(25)
    expect(milestoneCrossed(48, 52)).toBe(50)
    expect(milestoneCrossed(99, 100)).toBe(100)
    expect(milestoneCrossed(120, 150)).toBe(150)
    expect(milestoneCrossed(140, 0)).toBeNull() // a miss
  })

  it('names the big ones', () => {
    expect(milestoneName(50)).toBeNull()
    expect(milestoneName(100)).toBe('LEGENDARY!')
    expect(milestoneName(150)).toBe('150 COMBO!')
    expect(milestoneName(200)).toBe('UNSTOPPABLE!')
    expect(milestoneName(300)).toBe('GODLIKE!')
  })
})
