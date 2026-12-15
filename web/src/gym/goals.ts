/** What the session goals are measured against. */
export interface GoalStats {
  /** Phrases played at 70% or better. */
  okPhrases: number
  /** Longest run of hits in a row. */
  combo: number
  seconds: number
  /** Different exercises played. */
  moves: number
}

export interface Goal {
  key: keyof GoalStats
  need: number
  text: string
  done: boolean
}

/** Three sizes per goal kind: easy, medium, hard. */
const KINDS: { key: keyof GoalStats; sizes: [number, number, number]; text: (n: number) => string }[] = [
  { key: 'okPhrases', sizes: [3, 5, 8], text: (n) => `${n} phrases at 70% or better` },
  { key: 'combo', sizes: [8, 15, 25], text: (n) => `A combo of ${n}` },
  { key: 'seconds', sizes: [180, 300, 600], text: (n) => `Play for ${n / 60} minutes` },
  { key: 'moves', sizes: [3, 5, 7], text: (n) => `Play ${n} different exercises` },
]

/** Small seeded random numbers (mulberry32), so a coach's choices can be replayed in tests. */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Three goals of different kinds for one workout; `tier` 0..2 picks their size. */
export function pickGoals(seed: number, tier: 0 | 1 | 2): Goal[] {
  const r = rng(seed)
  const kinds = [...KINDS].sort(() => r() - 0.5).slice(0, 3)
  return kinds.map((k) => {
    // Mostly the tier's size, sometimes one easier, so there's usually a quick win.
    const size = Math.max(0, tier - (r() < 0.35 ? 1 : 0))
    const need = k.sizes[size]
    return { key: k.key, need, text: k.text(need), done: false }
  })
}

/** Marks goals the stats now meet; returns the ones that just got done. */
export function checkGoals(goals: Goal[], s: GoalStats): Goal[] {
  const fresh: Goal[] = []
  for (const g of goals) {
    if (!g.done && s[g.key] >= g.need) {
      g.done = true
      fresh.push(g)
    }
  }
  return fresh
}
