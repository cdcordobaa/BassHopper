import { midiToName, sameNoteForgiving } from '../music/notes'
import type { TimedNote } from './chart'
import { OVERDRIVE_NOTES } from './gold'

export type Grade = 'perfect' | 'good' | 'miss'

/** What a judgment did to a gold riff: a gold note hit, the whole riff nailed, or the riff broken. */
export type GoldEvent = 'hit' | 'complete' | 'broken'

export interface Judgment {
  kind: 'judgment'
  idx: number
  grade: Grade
  /** Positive = late, negative = early (seconds). */
  delta?: number
  gold?: GoldEvent
}

export interface WrongNote {
  kind: 'wrong'
  idx: number
  played: string
  needed: string
}

export interface ScoreSummary {
  perfect: number
  good: number
  miss: number
  total: number
  accuracy: number
  stars: 0 | 1 | 2 | 3
  score: number
  maxCombo: number
}

export interface Windows {
  perfect: number
  good: number
}

export const NORMAL_WINDOWS: Windows = { perfect: 0.05, good: 0.1 }
export const ROOKIE_WINDOWS: Windows = { perfect: 0.1, good: 0.2 }

export function starsFor(accuracy: number): 0 | 1 | 2 | 3 {
  if (accuracy >= 0.92) return 3
  if (accuracy >= 0.75) return 2
  if (accuracy >= 0.5) return 1
  return 0
}

/** Matches played notes against a timed chart. Pure logic: feed it note-ons and the clock. */
export class Scorer {
  readonly notes: TimedNote[]
  readonly grades: (Grade | null)[]
  combo = 0
  maxCombo = 0
  score = 0
  /** Mutable so timing windows can change mid-run (Rookie toggle). */
  windows: Windows
  /** Judged notes left in Overdrive (score ×2 on top of the combo multiplier). */
  overdrive = 0
  /** Index of the first note not yet judged: everything before it is settled, so loops skip it. */
  private head = 0
  /** Gold riffs: note idx → run number, and per run how many notes are still to hit (-1 = broken). */
  private runOf = new Map<number, number>()
  private runLeft: number[] = []

  constructor(notes: TimedNote[], windows: Windows = NORMAL_WINDOWS) {
    this.notes = notes
    this.windows = windows
    this.grades = notes.map(() => null)
  }

  /** Marks runs of note indices as gold riffs (see game/gold.ts). Call before play starts. */
  setGold(runs: number[][]) {
    this.runOf.clear()
    this.runLeft = runs.map((r) => r.length)
    runs.forEach((r, k) => r.forEach((idx) => this.runOf.set(idx, k)))
  }

  isGold(idx: number): boolean {
    return this.runOf.has(idx)
  }

  /** A note was played at time t (already latency-corrected). */
  onNote(midi: number, t: number): Judgment | WrongNote | null {
    let best = -1
    let bestDist = Infinity
    let nearestWrong = -1
    for (let i = this.head; i < this.notes.length; i++) {
      const n = this.notes[i]
      if (this.grades[n.idx] !== null) continue
      const dist = Math.abs(t - n.time)
      if (dist > this.windows.good) {
        if (n.time > t) break
        continue
      }
      if (sameNoteForgiving(midi, n.midi)) {
        if (dist < bestDist) {
          best = n.idx
          bestDist = dist
        }
      } else if (nearestWrong < 0) nearestWrong = n.idx
    }
    if (best >= 0) {
      const grade: Grade = bestDist <= this.windows.perfect ? 'perfect' : 'good'
      const gold = this.grade(best, grade)
      return withGold({ kind: 'judgment', idx: best, grade, delta: t - this.notes[best].time }, gold)
    }
    if (nearestWrong >= 0) {
      this.combo = 0
      return {
        kind: 'wrong',
        idx: nearestWrong,
        played: midiToName(midi, false),
        needed: midiToName(this.notes[nearestWrong].midi, false),
      }
    }
    return null
  }

  /** First note not yet judged. */
  nextUnjudged(): TimedNote | undefined {
    this.advance()
    for (let i = this.head; i < this.notes.length; i++) if (this.grades[this.notes[i].idx] === null) return this.notes[i]
    return undefined
  }

  /**
   * Adds notes to the end of an endless chart. They must come after every note already there,
   * with `idx` continuing the sequence (idx === position in `notes`).
   */
  append(notes: TimedNote[]) {
    for (const n of notes) {
      this.notes.push(n)
      this.grades.push(null)
    }
  }

  /** Force a judgment (used by wait mode when you finally play the held note). */
  hit(idx: number, grade: Grade): Judgment {
    return withGold({ kind: 'judgment', idx, grade }, this.grade(idx, grade))
  }

  /**
   * Signed offset from t to the nearest unjudged note of the same pitch within maxDist.
   * Lets a session learn latency even when it is too far off for notes to score.
   */
  nearestSamePitchDelta(midi: number, t: number, maxDist: number): number | null {
    let best: number | null = null
    for (const n of this.notes) {
      if (this.grades[n.idx] !== null || !sameNoteForgiving(midi, n.midi)) continue
      const d = t - n.time
      if (Math.abs(d) <= maxDist && (best === null || Math.abs(d) < Math.abs(best))) best = d
    }
    return best
  }

  /** Marks notes whose window has passed as misses. */
  tick(now: number): Judgment[] {
    const out: Judgment[] = []
    this.advance()
    for (let i = this.head; i < this.notes.length; i++) {
      const n = this.notes[i]
      if (n.time + this.windows.good >= now) break
      if (this.grades[n.idx] === null) {
        const gold = this.grade(n.idx, 'miss')
        out.push(withGold({ kind: 'judgment', idx: n.idx, grade: 'miss' }, gold))
      }
    }
    return out
  }

  multiplier(): number {
    return Math.min(4, 1 + Math.floor(this.combo / 8))
  }

  summary(): ScoreSummary {
    const count = (g: Grade) => this.grades.filter((x) => x === g).length
    const perfect = count('perfect')
    const good = count('good')
    const total = this.notes.length
    const accuracy = total ? (perfect + 0.6 * good) / total : 0
    return {
      perfect,
      good,
      miss: total - perfect - good,
      total,
      accuracy,
      stars: starsFor(accuracy),
      score: this.score,
      maxCombo: this.maxCombo,
    }
  }

  private advance() {
    while (this.head < this.notes.length && this.grades[this.notes[this.head].idx] !== null) this.head++
  }

  private grade(idx: number, grade: Grade): GoldEvent | undefined {
    this.grades[idx] = grade
    const run = this.runOf.get(idx)
    const boost = this.overdrive > 0 ? 2 : 1
    if (this.overdrive > 0) this.overdrive--
    if (grade === 'miss') {
      this.combo = 0
      if (run === undefined || this.runLeft[run] < 0) return undefined
      this.runLeft[run] = -1
      return 'broken'
    }
    const gold = run !== undefined ? 2 : 1
    this.score += (grade === 'perfect' ? 100 : 60) * this.multiplier() * boost * gold
    this.combo++
    this.maxCombo = Math.max(this.maxCombo, this.combo)
    if (run === undefined) return undefined
    if (this.runLeft[run] < 0) return 'hit'
    this.runLeft[run]--
    if (this.runLeft[run] > 0) return 'hit'
    this.overdrive = OVERDRIVE_NOTES
    return 'complete'
  }
}

function withGold(j: Judgment, gold: GoldEvent | undefined): Judgment {
  if (gold) j.gold = gold
  return j
}
