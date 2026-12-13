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

/**
 * One rung of the ladder: which movements, how busy, how fast. You climb the tempo from `bpm[0]`;
 * a clean phrase at `bpm[1]` or faster graduates you to the next stage.
 */
export interface Stage {
  name: string
  /** What this stage adds, for the ladder screen and the unlock message. */
  adds: string
  drills: DrillId[]
  density: Density
  bpm: readonly [number, number]
  /** Neck positions (base fret) drills may use. */
  frets: readonly [number, number]
  variant: boolean
  burst: boolean
}

/** Easy to hard. Each stage adds one new thing. */
export const STAGES: Stage[] = [
  { name: 'First steps', adds: '1-2-3-4 on one string, quarter notes', drills: ['one'], density: 1, bpm: [60, 80], frets: [5, 5], variant: false, burst: false },
  { name: 'Two strings', adds: 'crossing to the next string', drills: ['one', 'two'], density: 1, bpm: [60, 85], frets: [5, 5], variant: false, burst: false },
  { name: 'Spider', adds: 'all four strings', drills: ['two', 'spider'], density: 1, bpm: [65, 95], frets: [5, 5], variant: false, burst: false },
  { name: 'Eighth notes', adds: 'two notes per beat', drills: ['one', 'two', 'spider'], density: 2, bpm: [55, 75], frets: [5, 5], variant: false, burst: false },
  { name: 'Around the neck', adds: 'new positions, low and high', drills: ['two', 'spider'], density: 2, bpm: [55, 78], frets: [3, 7], variant: false, burst: false },
  { name: 'Rhythm swaps', adds: 'long-short and short-long bars', drills: ['spider', 'two'], density: 2, bpm: [58, 80], frets: [3, 7], variant: true, burst: false },
  { name: 'Finger swaps', adds: 'mixed finger orders (fingers 3 and 4)', drills: ['spider', 'swaps'], density: 2, bpm: [58, 80], frets: [3, 8], variant: true, burst: false },
  { name: 'Speed bursts', adds: 'a quick beat, then relax', drills: ['spider', 'swaps'], density: 2, bpm: [60, 84], frets: [2, 8], variant: true, burst: true },
  { name: 'Skips & octaves', adds: 'jumping over a string', drills: ['swaps', 'skips', 'octaves'], density: 2, bpm: [60, 85], frets: [2, 8], variant: true, burst: true },
  { name: 'Scales', adds: 'pentatonic and major shapes', drills: ['penta', 'major', 'skips', 'octaves'], density: 2, bpm: [62, 90], frets: [2, 9], variant: true, burst: true },
  { name: 'Shifts', adds: 'moving the whole hand', drills: ['shift', 'spider', 'swaps', 'penta'], density: 2, bpm: [62, 92], frets: [1, 9], variant: true, burst: true },
  { name: 'Triplets', adds: 'three notes per beat', drills: ['spider', 'swaps', 'skips', 'penta', 'major', 'shift'], density: 3, bpm: [55, 80], frets: [1, 9], variant: false, burst: true },
  { name: '16ths', adds: 'four notes per beat', drills: ['spider', 'swaps', 'skips', 'octaves', 'penta', 'major', 'shift'], density: 4, bpm: [50, 75], frets: [1, 9], variant: true, burst: true },
  { name: 'Endless', adds: 'everything, as fast as you can stay clean', drills: ['spider', 'swaps', 'skips', 'octaves', 'penta', 'major', 'shift'], density: 4, bpm: [60, Infinity], frets: [1, 9], variant: true, burst: true },
]

export const BEATS = 4
const PHRASE_BARS = 4
/** A rest bar after this many phrases. */
const REST_EVERY = 2
export const MIN_BPM = 45
export const MAX_BPM = 160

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

/** Standard deviation of the hit timings, in ms (null with too few hits to say). */
export function spreadMs(offsets: number[]): number | null {
  if (offsets.length < 4) return null
  const mean = offsets.reduce((a, b) => a + b, 0) / offsets.length
  const v = offsets.reduce((a, b) => a + (b - mean) ** 2, 0) / offsets.length
  return Math.sqrt(v) * 1000
}

export const notesPerSec = (l: GymLevel) => (l.bpm * l.density) / 60

/** A free-choice "stage": your own drill mix with everything on, no graduation. */
export function freeStage(drills: DrillId[], density: Density = 2): Stage {
  return { name: 'Free mix', adds: 'your own drills', drills, density, bpm: [60, Infinity], frets: [1, 9], variant: true, burst: true }
}

export interface CoachOptions {
  /** The ladder to climb (defaults to STAGES). A one-stage list = free mode. */
  stages?: Stage[]
  stage?: number
  /** Starting tempo; defaults to the stage's starting tempo. */
  bpm?: number
  /** Timing spread (ms) a phrase must stay under to count as clean. */
  cleanSpreadMs?: number
}

const finite = (n: number) => (Number.isFinite(n) ? n : MAX_BPM)

/**
 * Plans an endless workout one bar at a time and adapts to how you play.
 * You climb a ladder of stages, each adding one new movement or rhythm. Within a stage the tempo
 * climbs after clean phrases (a little after nearly clean ones) and drops after sloppy ones;
 * a clean phrase at the stage's target tempo unlocks the next stage. Struggling well below a
 * stage's starting tempo steps back down a stage.
 * Phrases of 4 bars rotate through the stage's drills at new spots on the neck; a rest bar comes
 * every 2 phrases.
 */
export class Coach {
  level: GymLevel
  stage: number
  readonly stages: Stage[]
  /** Fastest clean level so far this session. */
  peak: GymLevel | null = null
  /** Highest stage reached this session. */
  topStage: number
  cleanPhrases = 0
  lastHitRate: number | null = null
  lastSpread: number | null = null
  /** Short message about the latest change ("Faster: 72 BPM"). */
  news: string | null = null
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

  constructor(opts: CoachOptions = {}) {
    this.stages = opts.stages?.length ? opts.stages : STAGES
    this.stage = Math.max(0, Math.min(this.stages.length - 1, opts.stage ?? 0))
    this.topStage = this.stage
    const st = this.current
    this.level = { density: st.density, bpm: clampBpm(opts.bpm ?? st.bpm[0]) }
    this.cleanSpread = opts.cleanSpreadMs ?? 40
    this.drill = st.drills[0]
  }

  get current(): Stage {
    return this.stages[this.stage]
  }

  /** 0..1: how close the tempo is to unlocking the next stage. */
  get progress(): number {
    const [a, b] = this.current.bpm
    if (!Number.isFinite(b)) return 1
    return Math.max(0, Math.min(1, (this.level.bpm - a) / (b - a)))
  }

  /** After a break: pick up a few BPM slower. */
  warmBackIn() {
    this.level.bpm = clampBpm(Math.max(this.current.bpm[0] - 5, this.level.bpm - 4))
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
    const st = this.current
    let kind: BarKind = 'play'
    if (inPhrase === 3 && st.burst) kind = 'burst'
    else if (inPhrase === 2 && st.variant && this.level.density % 2 === 0) kind = 'variant'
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
    const st = this.current
    this.drill = st.drills[this.phrase % st.drills.length]
    const n = this.appearances.get(this.drill) ?? 0
    this.appearances.set(this.drill, n + 1)
    const d = findDrill(this.drill)
    this.stream = new DrillStream(d, positionFor(d, n, st.frets), n)
  }

  private setStage(i: number, bpm: number) {
    this.stage = i
    this.topStage = Math.max(this.topStage, i)
    this.level = { density: this.current.density, bpm: clampBpm(bpm) }
  }

  /** Looks at the bars judged since the last decision and moves the tempo (and stage). */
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
    const st = this.current
    const even = spread === null || spread <= this.cleanSpread
    const clean = rate >= 0.9 && even

    if (clean) {
      this.cleanPhrases++
      if (!this.peak || notesPerSec(l) > notesPerSec(this.peak)) this.peak = { ...l }
      if (burstRate < 0.7) {
        this.news = 'Clean! Nail the bursts to speed up'
        return
      }
      if (l.bpm >= st.bpm[1] && this.stage < this.stages.length - 1) {
        this.setStage(this.stage + 1, this.stages[this.stage + 1].bpm[0])
        this.cleanPhrases = 0
        this.news = `Unlocked: ${this.current.name}, ${this.current.adds}`
        return
      }
      l.bpm = clampBpm(Math.min(l.bpm + (l.bpm >= 110 ? 2 : 3), finite(st.bpm[1])))
      this.news = `Faster: ${l.bpm} BPM`
    } else if (rate >= 0.8 && even) {
      // Nearly clean: creep up so steady progress still shows.
      l.bpm = clampBpm(Math.min(l.bpm + 1, finite(st.bpm[1])))
      this.news = `Nearly clean: ${l.bpm} BPM`
    } else if (rate < 0.65) {
      this.cleanPhrases = 0
      const floor = st.bpm[0] - 8
      if (l.bpm - 5 < floor && this.stage > 0) {
        const prev = this.stages[this.stage - 1]
        this.setStage(this.stage - 1, Number.isFinite(prev.bpm[1]) ? prev.bpm[1] - 8 : prev.bpm[0])
        this.news = `Back to ${this.current.name} for a bit`
      } else {
        l.bpm = clampBpm(Math.max(floor, l.bpm - 5))
        this.news = `Easing off: ${l.bpm} BPM`
      }
    } else {
      this.news = !even ? 'Even out the timing to speed up' : 'Holding the tempo'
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

const clampBpm = (b: number) => Math.max(MIN_BPM, Math.min(MAX_BPM, Math.round(b)))
