/**
 * How "hyped" the 3D highway is, from the combo alone (pure, so it can be tested).
 *
 *   heat       0 below the first tier (combo 10), rising to 1 at combo 100: scales particle
 *              counts, speed lines, camera kick, glow and background warmth
 *   milestone  combos that earn a shockwave and a flash: 25, 50, 100, then every 50
 */

export const HEAT_FROM = 10
export const HEAT_FULL = 100

export function heatFor(combo: number): number {
  if (combo < HEAT_FROM) return 0
  return Math.min(1, 0.15 + (0.85 * (combo - HEAT_FROM)) / (HEAT_FULL - HEAT_FROM))
}

export function isMilestone(combo: number): boolean {
  return combo === 25 || combo === 50 || (combo >= 100 && combo % 50 === 0)
}

/** The milestone reached going from `prev` to `combo` (the highest, if several), or null. */
export function milestoneCrossed(prev: number, combo: number): number | null {
  if (combo <= prev) return null
  for (let c = combo; c > prev; c--) if (isMilestone(c)) return c
  return null
}

/** Call-out for milestones that have no tier of their own (25 and 50 already do). */
export function milestoneName(combo: number): string | null {
  if (combo < 100) return null
  if (combo === 100) return 'LEGENDARY!'
  if (combo === 200) return 'UNSTOPPABLE!'
  if (combo >= 300 && combo % 100 === 0) return 'GODLIKE!'
  return `${combo} COMBO!`
}
