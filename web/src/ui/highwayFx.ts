import type { TimedNote } from '../game/chart'
import type { Grade } from '../game/scorer'

/** Combo levels that change the scene, with the call-out shown when you reach each. */
export const TIERS = [
  { combo: 10, name: 'ON FIRE!' },
  { combo: 25, name: 'STAGE LIGHTS!' },
  { combo: 50, name: 'GOLDEN!' },
] as const

export interface Spark {
  x: number
  y: number
  vx: number
  vy: number
  life: number
  max: number
  color: string
  size: number
}

export type FxEvent = { kind: 'hit'; note: TimedNote; grade: Grade } | { kind: 'miss'; note: TimedNote }

const MAX_SPARKS = 400

/**
 * Highway effects state, driven only by the grades the sessions already write:
 * it spots notes that just got judged, so Play, Riff Arena and riffs need no extra wiring.
 */
export class HighwayFx {
  sparks: Spark[] = []
  /** How hard each string is vibrating, 0..1 (decays). */
  wobble = [0, 0, 0, 0]
  /** Miss flash per string, 0..1 (decays): the string goes dull. */
  dull = [0, 0, 0, 0]
  /** Lane flash on a perfect hit, 0..1 (decays). */
  flash = [0, 0, 0, 0]
  combo = 0
  /** Highest tier reached in this run (index into TIERS, -1 = none) and when it was reached. */
  tier = -1
  tierAt = -Infinity
  /** A combo of 10+ just broke: brief red edge. */
  broke = 0
  private seen: (Grade | null)[] = []
  private seenFor: (Grade | null)[] | null = null

  /** Compares grades with last frame and returns the notes judged since. */
  sync(notes: TimedNote[], grades: (Grade | null)[], clock: number): FxEvent[] {
    if (grades === this.seenFor && grades.length > this.seen.length) {
      // An endless chart grew: new notes start unjudged, keep the combo going.
      for (let i = this.seen.length; i < grades.length; i++) this.seen.push(null)
    }
    if (grades !== this.seenFor || grades.length !== this.seen.length) {
      // A new run or a new pass: start over without replaying old grades.
      this.seenFor = grades
      this.seen = grades.slice()
      this.combo = 0
      this.tier = -1
      return []
    }
    const events: FxEvent[] = []
    for (let i = 0; i < grades.length; i++) {
      const g = grades[i]
      if (g === this.seen[i]) continue
      this.seen[i] = g
      const note = notes.find((n) => n.idx === i)
      if (!note || g === null) continue
      if (g === 'miss') {
        if (this.combo >= TIERS[0].combo) this.broke = 1
        this.combo = 0
        this.tier = -1
        this.dull[note.string] = 1
        this.wobble[note.string] = 0
        events.push({ kind: 'miss', note })
      } else {
        this.combo++
        const t = TIERS.findLastIndex((x) => this.combo >= x.combo)
        if (t > this.tier) {
          this.tier = t
          this.tierAt = clock
        }
        this.wobble[note.string] = 1
        if (g === 'perfect') this.flash[note.string] = 1
        events.push({ kind: 'hit', note, grade: g })
      }
    }
    return events
  }

  burst(x: number, y: number, color: string, count: number, power: number) {
    for (let i = 0; i < count; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.1
      const v = power * (0.4 + Math.random() * 0.8)
      const max = 0.35 + Math.random() * 0.45
      this.sparks.push({
        x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: max, max,
        color: Math.random() < 0.3 ? '#ffffff' : color, size: 1.5 + Math.random() * 2.5,
      })
    }
    if (this.sparks.length > MAX_SPARKS) this.sparks.splice(0, this.sparks.length - MAX_SPARKS)
  }

  step(dt: number, gravity: number) {
    for (let i = 0; i < 4; i++) {
      this.wobble[i] *= Math.exp(-dt * 2.5)
      this.dull[i] *= Math.exp(-dt * 3)
      this.flash[i] *= Math.exp(-dt * 9)
    }
    this.broke *= Math.exp(-dt * 4)
    let k = 0
    for (const s of this.sparks) {
      s.life -= dt
      if (s.life <= 0) continue
      s.vy += gravity * dt
      s.x += s.vx * dt
      s.y += s.vy * dt
      this.sparks[k++] = s
    }
    this.sparks.length = k
  }
}
