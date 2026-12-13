import type { StringIndex } from '../music/notes'
import { DrillStream, findDrill, positionFor, type DrillId } from './drills'

/** Notes per beat: quarters, eighths, triplets, 16ths. */
export type Density = 1 | 2 | 3 | 4

export const DENSITY_NAME: Record<Density, string> = { 1: 'quarters', 2: 'eighths', 3: 'triplets', 4: '16ths' }

/**
 * play    — the drill, straight
 * variant — the same notes in a long-short or short-long rhythm (drives the quick pairs)
 * burst   — a beat of double speed, then a long note to land on and relax, twice
 * rest    — a bar off: shake out, breathe (the band keeps time)
 */
export type BarKind = 'play' | 'variant' | 'burst' | 'rest'

export interface BarNote {
  /** Beat within the bar. */
  t: number
  dur: number
  string: StringIndex
  fret: number
}

export interface BarPlan {
  index: number
  phrase: number
  kind: BarKind
  drill: DrillId
  bpm: number
  density: Density
  /** What the rhythm is called on screen. */
  rhythm: string
  notes: BarNote[]
  cue: string
}

export interface BarResult {
  bar: number
  hits: number
  total: number
  /** Timing of each hit in seconds (+ late, − early). */
  offsets: number[]
}

export interface GymLevel {
  bpm: number
  density: Density
}

export const BEATS = 4
const PHRASE_BARS = 4
/** A rest bar after this many phrases. */
const REST_EVERY = 2
export const MIN_BPM = 50
export const MAX_BPM = 160
/** At this tempo the rhythm gets busier (and the tempo drops back). */
const PROMOTE_AT: Record<Density, number> = { 1: 110, 2: 104, 3: 96, 4: Infinity }

export const CUES = [
  'Fingers close to the strings: lift just enough to clear them',
  'Soft thumb behind the neck, no squeezing',
  'Plucking hand: strict index-middle alternation',
  'Press just behind the fret, as light as still sounds clean',
  'Leave each finger down until the next one lands',
  'Relax into the long notes',
  'Shoulders down, breathe out',
  'Loose wrist, loose forearm',
]
export const REST_CUES = [
  'Rest bar: shake out both hands',
  'Rest bar: drop your shoulders, breathe',
  'Rest bar: wiggle your fingers loose',
]

export interface CoachOptions {
  drills: DrillId[]
  start: GymLevel
  /** Timing spread (ms) a phrase must stay under to count as clean. */
  cleanSpreadMs?: number
}

/** Standard deviation of the hit timings, in ms (null with too few hits to say). */
export function spreadMs(offsets: number[]): number | null {
  if (offsets.length < 4) return null
  const mean = offsets.reduce((a, b) => a + b, 0) / offsets.length
  const v = offsets.reduce((a, b) => a + (b - mean) ** 2, 0) / offsets.length
  return Math.sqrt(v) * 1000
}

export const notesPerSec = (l: GymLevel) => (l.bpm * l.density) / 60

/**
 * Plans an endless workout one bar at a time and adapts to how you play.
 * Phrases of 4 bars (play, play, variant, burst) rotate through the chosen drills, each time at a
 * new spot on the neck; a rest bar comes every 2 phrases. Tempo climbs after clean phrases and
 * drops after sloppy ones; past a threshold the rhythm gets busier and the tempo resets lower.
 */
export class Coach {
  level: GymLevel
  /** Fastest clean level so far this session. */
  peak: GymLevel | null = null
  cleanPhrases = 0
  lastHitRate: number | null = null
  lastSpread: number | null = null
  /** Short message about the latest change ("Faster: 72 BPM"). */
  news: string | null = null

  private readonly drills: DrillId[]
  /** Timing spread (ms) a phrase must stay under to count as clean; adjustable (Rookie timing). */
  cleanSpread: number
  private bar = 0
  private phrase = -1
  private stream: DrillStream | null = null
  private drill: DrillId
  private appearances = new Map<DrillId, number>()
  private pending: (BarResult & { kind: BarKind })[] = []
  private kinds = new Map<number, BarKind>()
  /** Bars into the current phrase cycle (phrase bars plus the rest bar). */
  private slot = 0

  constructor(opts: CoachOptions) {
    this.drills = opts.drills.length ? opts.drills : ['spider']
    this.level = { ...opts.start }
    this.cleanSpread = opts.cleanSpreadMs ?? 40
    this.drill = this.drills[0]
  }

  /** After a break: pick up a few BPM slower. */
  warmBackIn() {
    this.level.bpm = clampBpm(this.level.bpm - 4)
  }

  /** The next bar to play. */
  next(): BarPlan {
    const cycle = PHRASE_BARS * REST_EVERY + 1
    const inCycle = this.slot % cycle
    this.slot++
    const index = this.bar++
    if (inCycle === cycle - 1) return this.plan(index, 'rest')
    const inPhrase = inCycle % PHRASE_BARS
    if (inPhrase === 0) this.startPhrase()
    const kind: BarKind = inPhrase === 3 ? 'burst' : inPhrase === 2 && this.level.density % 2 === 0 ? 'variant' : 'play'
    return this.plan(index, kind)
  }

  /** How a bar went, once all its notes are judged. */
  report(r: BarResult) {
    const kind = this.kinds.get(r.bar)
    this.kinds.delete(r.bar)
    if (!kind || kind === 'rest' || r.total === 0) return
    this.pending.push({ ...r, kind })
  }

  private startPhrase() {
    this.phrase++
    this.adapt()
    this.drill = this.drills[this.phrase % this.drills.length]
    const n = this.appearances.get(this.drill) ?? 0
    this.appearances.set(this.drill, n + 1)
    const d = findDrill(this.drill)
    this.stream = new DrillStream(d, positionFor(d, n), n)
  }

  /** Looks at the bars judged since the last decision and moves the tempo. */
  private adapt() {
    const steady = this.pending.filter((b) => b.kind !== 'burst')
    const bursts = this.pending.filter((b) => b.kind === 'burst')
    if (steady.length < 2) return
    this.pending = []
    const hits = steady.reduce((a, b) => a + b.hits, 0)
    const total = steady.reduce((a, b) => a + b.total, 0)
    const rate = total ? hits / total : 0
    const spread = spreadMs(steady.flatMap((b) => b.offsets))
    const burstRate = bursts.length ? bursts.reduce((a, b) => a + b.hits, 0) / bursts.reduce((a, b) => a + b.total, 0) : 1
    this.lastHitRate = rate
    this.lastSpread = spread
    const l = this.level
    const clean = rate >= 0.9 && (spread === null || spread <= this.cleanSpread)

    if (clean) {
      this.cleanPhrases++
      if (!this.peak || notesPerSec(l) > notesPerSec(this.peak)) this.peak = { ...l }
      if (burstRate < 0.7) {
        this.news = 'Clean! Nail the bursts to speed up'
        return
      }
      const step = l.bpm >= 110 ? 2 : 3
      l.bpm = Math.min(MAX_BPM, l.bpm + step)
      if (l.bpm >= PROMOTE_AT[l.density] && l.density < 4) {
        const d = l.density
        l.density = (d + 1) as Density
        l.bpm = clampBpm(Math.round(((l.bpm * d) / (d + 1)) * 1.1))
        this.news = `GymLevel up: ${DENSITY_NAME[l.density]} at ${l.bpm} BPM`
      } else this.news = `Faster: ${l.bpm} BPM`
    } else if (rate < 0.7) {
      this.cleanPhrases = 0
      l.bpm = clampBpm(l.bpm - 5)
      if (l.bpm < 56 && l.density > 1) {
        const d = l.density
        l.density = (d - 1) as Density
        l.bpm = clampBpm(Math.round(((l.bpm * d) / (d - 1)) * 0.9))
        this.news = `Easing off: ${DENSITY_NAME[l.density]} at ${l.bpm} BPM`
      } else this.news = `Easing off: ${l.bpm} BPM`
    } else {
      this.news = spread !== null && spread > this.cleanSpread ? 'Even out the timing to speed up' : 'Holding the tempo'
    }
  }

  private plan(index: number, kind: BarKind): BarPlan {
    this.kinds.set(index, kind)
    const { bpm, density } = this.level
    const base = { index, phrase: this.phrase, kind, drill: this.drill, bpm, density }
    if (kind === 'rest') {
      return { ...base, rhythm: 'rest', notes: [], cue: REST_CUES[Math.max(0, this.phrase) % REST_CUES.length] }
    }
    const cue = CUES[this.phrase % CUES.length]
    const take = (n: number) => this.stream!.take(n)
    if (kind === 'variant') {
      const longFirst = this.phrase % 2 === 0
      const pos = take(BEATS * 2)
      const notes = pos.map((p, i) => {
        const beat = Math.floor(i / 2)
        const first = i % 2 === 0
        const long = first === longFirst
        const t = beat + (first ? 0 : longFirst ? 0.75 : 0.25)
        return { ...p, t, dur: long ? 0.75 : 0.25 }
      })
      return { ...base, rhythm: longFirst ? 'long-short' : 'short-long', notes, cue }
    }
    if (kind === 'burst') {
      const fast = Math.min(density * 2, 6)
      const notes: BarNote[] = []
      for (let beat = 0; beat < BEATS; beat++) {
        if (beat % 2 === 0) take(fast).forEach((p, i) => notes.push({ ...p, t: beat + i / fast, dur: 1 / fast }))
        else notes.push({ ...take(1)[0], t: beat, dur: 1 })
      }
      return { ...base, rhythm: 'burst', notes, cue: 'Burst: quick and light, then relax on the long note' }
    }
    const notes = take(BEATS * density).map((p, i) => ({ ...p, t: i / density, dur: 1 / density }))
    return { ...base, rhythm: DENSITY_NAME[density], notes, cue }
  }
}

const clampBpm = (b: number) => Math.max(MIN_BPM, Math.min(MAX_BPM, b))
