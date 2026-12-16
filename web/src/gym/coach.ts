import { positionToMidi, type StringIndex } from '../music/notes'
import { DrillStream, findDrill, positionFor, type DrillId } from './drills'
import { checkGoals, pickGoals, rng, type Goal, type GoalStats } from './goals'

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
  /** A taste of the next stage (doesn't slow you down if it's rough). */
  peek: boolean
  /** An exercise from an earlier stage, mixed in for variety. */
  review: boolean
  /** The phrase's key note, for the band's chords. */
  root: number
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
  /** Early stages: a kinder judge (fewer hits and looser timing count as clean). */
  gentle?: boolean
}

/** Easy to hard. Each stage adds one new thing; the first four judge more gently. */
export const STAGES: Stage[] = [
  { name: 'First steps', adds: 'one string at a time: 1-2-3-4, trills, anchor finger', drills: ['one', 'trill', 'pedal', 'open'], density: 1, bpm: [60, 80], frets: [3, 7], variant: false, burst: false, gentle: true },
  { name: 'Two strings', adds: 'crossing strings, root-fifth-octave, little riffs', drills: ['one', 'two', 'trill', 'pedal', 'fifths', 'riffs'], density: 1, bpm: [60, 85], frets: [3, 7], variant: false, burst: false, gentle: true },
  { name: 'Spider', adds: 'all four strings', drills: ['two', 'spider', 'fifths', 'riffs', 'trill'], density: 1, bpm: [65, 95], frets: [3, 7], variant: false, burst: false, gentle: true },
  { name: 'Eighth notes', adds: 'two notes per beat', drills: ['one', 'two', 'spider', 'trill', 'pedal', 'riffs'], density: 2, bpm: [55, 75], frets: [3, 7], variant: false, burst: false, gentle: true },
  { name: 'Around the neck', adds: 'new positions, low and high', drills: ['two', 'spider', 'fifths', 'riffs', 'open'], density: 2, bpm: [55, 78], frets: [2, 8], variant: false, burst: false },
  { name: 'Rhythm swaps', adds: 'long-short and short-long bars', drills: ['spider', 'two', 'trill', 'riffs'], density: 2, bpm: [58, 80], frets: [2, 8], variant: true, burst: false },
  { name: 'Finger swaps', adds: 'mixed finger orders (fingers 3 and 4)', drills: ['spider', 'swaps', 'trill', 'pedal'], density: 2, bpm: [58, 80], frets: [2, 8], variant: true, burst: false },
  { name: 'Speed bursts', adds: 'a quick beat, then relax', drills: ['spider', 'swaps', 'riffs', 'fifths'], density: 2, bpm: [60, 84], frets: [2, 8], variant: true, burst: true },
  { name: 'Skips & octaves', adds: 'jumping over a string', drills: ['swaps', 'skips', 'octaves', 'riffs'], density: 2, bpm: [60, 85], frets: [2, 8], variant: true, burst: true },
  { name: 'Scales', adds: 'pentatonic and major shapes', drills: ['penta', 'major', 'skips', 'octaves', 'riffs'], density: 2, bpm: [62, 90], frets: [2, 9], variant: true, burst: true },
  { name: 'Shifts', adds: 'moving the whole hand', drills: ['shift', 'spider', 'swaps', 'penta', 'fifths'], density: 2, bpm: [62, 92], frets: [1, 9], variant: true, burst: true },
  { name: 'Triplets', adds: 'three notes per beat', drills: ['spider', 'swaps', 'skips', 'penta', 'major', 'shift', 'trill'], density: 3, bpm: [55, 80], frets: [1, 9], variant: false, burst: true },
  { name: '16ths', adds: 'four notes per beat', drills: ['spider', 'swaps', 'skips', 'octaves', 'penta', 'major', 'shift', 'riffs'], density: 4, bpm: [50, 75], frets: [1, 9], variant: true, burst: true },
  { name: 'Endless', adds: 'everything, as fast as you can stay clean', drills: ['spider', 'swaps', 'skips', 'octaves', 'penta', 'major', 'shift', 'riffs', 'trill', 'fifths'], density: 4, bpm: [60, Infinity], frets: [1, 9], variant: true, burst: true },
]

/** XP that fills a stage's meter. Clean phrases give 3, nearly clean 2, decent 1. */
export const XP_TO_PASS = 30
/** Phrases on one stage without moving up before the mix pulls in older exercises. */
const MIX_AFTER = 3
/** …and before it starts offering sneak peeks of the next stage. */
const PEEK_AFTER = 6

interface Judge {
  /** Hit rate for a clean phrase. */
  clean: number
  /** Hit rate for nearly clean (tempo creeps up). */
  near: number
  /** Below this the tempo eases off. */
  sloppy: number
  /** Extra timing spread allowed, ms. */
  spreadBonus: number
}
const NORMAL_JUDGE: Judge = { clean: 0.9, near: 0.8, sloppy: 0.65, spreadBonus: 0 }
const GENTLE_JUDGE: Judge = { clean: 0.8, near: 0.7, sloppy: 0.55, spreadBonus: 20 }
export const judgeFor = (st: Stage): Judge => (st.gentle ? GENTLE_JUDGE : NORMAL_JUDGE)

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
  /** Saved XP per stage. */
  xp?: number[]
  /** Seeds the exercise mix and the goals (random by default). */
  seed?: number
}

const finite = (n: number) => (Number.isFinite(n) ? n : MAX_BPM)

/**
 * Plans an endless workout one bar at a time and adapts to how you play.
 * You climb a ladder of stages, each adding one new movement or rhythm. Within a stage the tempo
 * climbs after clean phrases (a little after nearly clean ones) and drops after sloppy ones.
 * You move up a stage either by playing cleanly at its target tempo or by filling its XP meter
 * with decent phrases. Struggling well below a stage's starting tempo steps back down a stage.
 * Phrases of 4 bars shuffle through the stage's exercises at new spots on the neck; the longer you
 * stay on one stage, the more the mix pulls in older exercises and sneak peeks of the next stage.
 * A rest bar comes every 2 phrases.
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
  /** XP per stage (ladder only). */
  readonly xp: number[]
  /** Phrases at 70% or better this session. */
  okPhrases = 0
  /** Exercises played this session. */
  readonly moves = new Set<DrillId>()
  readonly goals: Goal[]

  private bar = 0
  private phrase = -1
  private stream: DrillStream | null = null
  private drill: DrillId
  private peeking = false
  private reviewing = false
  private root = 40
  /** Phrases on this stage since it last moved up (stage or tempo). */
  private stall = 0
  private appearances = new Map<DrillId, number>()
  private pending: (BarResult & { kind: BarKind; peek: boolean })[] = []
  private kinds = new Map<number, { kind: BarKind; peek: boolean }>()
  /** Bars into the current phrase cycle (phrase bars plus the rest bar). */
  private slot = 0
  private readonly rand: () => number

  constructor(opts: CoachOptions = {}) {
    this.stages = opts.stages?.length ? opts.stages : STAGES
    this.stage = Math.max(0, Math.min(this.stages.length - 1, opts.stage ?? 0))
    this.topStage = this.stage
    const st = this.current
    this.level = { density: st.density, bpm: clampBpm(opts.bpm ?? st.bpm[0]) }
    this.cleanSpread = opts.cleanSpreadMs ?? 40
    this.drill = st.drills[0]
    this.xp = this.stages.map((_, i) => opts.xp?.[i] ?? 0)
    const seed = opts.seed ?? Math.floor(Math.random() * 2 ** 31)
    this.rand = rng(seed)
    const tier = this.ladder ? (this.stage < 4 ? 0 : this.stage < 9 ? 1 : 2) : 1
    this.goals = pickGoals(seed + 1, tier)
  }

  get current(): Stage {
    return this.stages[this.stage]
  }

  /** Climbing the ladder (as opposed to a one-stage free mix). */
  get ladder(): boolean {
    return this.stages.length > 1
  }

  /** 0..1: tempo progress toward the stage's target. */
  get tempoProgress(): number {
    const [a, b] = this.current.bpm
    if (!Number.isFinite(b)) return 1
    return Math.max(0, Math.min(1, (this.level.bpm - a) / (b - a)))
  }

  /** 0..1: the stage's XP meter. */
  get xpProgress(): number {
    return Math.min(1, this.xp[this.stage] / XP_TO_PASS)
  }

  /** 0..1: how close you are to the next stage, by whichever route is further along. */
  get progress(): number {
    return Math.max(this.tempoProgress, this.ladder ? this.xpProgress : 0)
  }

  /** After a break: pick up a few BPM slower. */
  warmBackIn() {
    this.level.bpm = clampBpm(Math.max(this.current.bpm[0] - 5, this.level.bpm - 4))
  }

  /** Marks goals met by these stats (plus the coach's own counts); returns the newly done ones. */
  checkGoals(s: Pick<GoalStats, 'combo' | 'seconds'>): Goal[] {
    return checkGoals(this.goals, { ...s, okPhrases: this.okPhrases, moves: this.moves.size })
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
    const k = this.kinds.get(r.bar)
    this.kinds.delete(r.bar)
    if (!k || k.kind === 'rest' || r.total === 0) return
    this.pending.push({ ...r, kind: k.kind, peek: k.peek })
  }

  private startPhrase() {
    this.phrase++
    this.adapt()
    this.drill = this.pickDrill()
    this.moves.add(this.drill)
    const n = this.appearances.get(this.drill) ?? 0
    this.appearances.set(this.drill, n + 1)
    const d = findDrill(this.drill)
    this.stream = new DrillStream(d, positionFor(d, n, this.current.frets), n)
    const first = d.cycle(this.stream.pos, n)[0]
    this.root = positionToMidi(first.string, first.fret)
    this.stall++
    if (this.peeking) this.news = `Sneak peek: ${d.name}, from ${this.stages[this.stage + 1].name}`
  }

  /**
   * Free mix: the chosen drills in turn. Ladder: a shuffle of the stage's exercises (never the
   * same one twice in a row). After a few phrases without moving up it mixes in exercises from
   * earlier stages, and after a few more, an occasional sneak peek of the next stage.
   */
  private pickDrill(): DrillId {
    const st = this.current
    this.peeking = false
    this.reviewing = false
    if (!this.ladder) return st.drills[this.phrase % st.drills.length]
    if (this.phrase === 0) return st.drills[0]

    const next = this.stages[this.stage + 1]
    if (next && this.stall >= PEEK_AFTER && this.stall % 4 === 2) {
      const fresh = next.drills.filter((d) => !st.drills.includes(d))
      if (fresh.length) {
        this.peeking = true
        return fresh[Math.floor(this.rand() * fresh.length)]
      }
    }

    const older = this.stall >= MIX_AFTER
      ? [...new Set(this.stages.slice(0, this.stage).flatMap((s) => s.drills))].filter((d) => !st.drills.includes(d))
      : []
    // The stage's own exercises weigh double, so older ones are a seasoning, not the meal.
    const pool = [...st.drills, ...st.drills, ...older].filter((d) => d !== this.drill)
    if (!pool.length) return this.drill
    const pick = pool[Math.floor(this.rand() * pool.length)]
    this.reviewing = !st.drills.includes(pick)
    return pick
  }

  private setStage(i: number, bpm: number) {
    this.stage = i
    this.topStage = Math.max(this.topStage, i)
    this.level = { density: this.current.density, bpm: clampBpm(bpm) }
    this.stall = 0
  }

  private unlockNext(how: string) {
    this.setStage(this.stage + 1, this.stages[this.stage + 1].bpm[0])
    this.cleanPhrases = 0
    this.news = `${how}: ${this.current.name}, ${this.current.adds}`
  }

  /** Looks at the bars judged since the last decision and moves the tempo (and stage). */
  private adapt() {
    const steady = this.pending.filter((b) => b.kind !== 'burst')
    const bursts = this.pending.filter((b) => b.kind === 'burst')
    if (steady.length < 2) return
    const allPeek = this.pending.every((b) => b.peek)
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
    const j = judgeFor(st)
    const even = spread === null || spread <= this.cleanSpread + j.spreadBonus
    const clean = rate >= j.clean && even
    if (rate >= 0.7) this.okPhrases++

    // A sneak peek is a taste, not a test: it never slows you down.
    if (allPeek) {
      this.news = clean ? `You're ready for that one!` : `That one's coming up later`
      return
    }

    const canClimb = this.ladder && this.stage < this.stages.length - 1
    if (canClimb) {
      const gain = clean ? 3 : rate >= j.near ? 2 : rate >= j.near - 0.1 ? 1 : 0
      this.xp[this.stage] = Math.min(XP_TO_PASS, this.xp[this.stage] + gain)
    }

    if (clean) {
      this.cleanPhrases++
      if (!this.peak || notesPerSec(l) > notesPerSec(this.peak)) this.peak = { ...l }
      if (burstRate < 0.7) {
        this.news = 'Clean! Nail the bursts to speed up'
        return
      }
      if (l.bpm >= st.bpm[1] && canClimb) return this.unlockNext('Unlocked')
      if (canClimb && this.xp[this.stage] >= XP_TO_PASS) return this.unlockNext('Earned by practice')
      const before = l.bpm
      l.bpm = clampBpm(Math.min(l.bpm + (l.bpm >= 110 ? 2 : 3), finite(st.bpm[1])))
      if (l.bpm > before) this.stall = 0
      this.news = `Faster: ${l.bpm} BPM`
      return
    }
    if (canClimb && this.xp[this.stage] >= XP_TO_PASS) return this.unlockNext('Earned by practice')
    if (rate >= j.near && even) {
      // Nearly clean: creep up so steady progress still shows.
      l.bpm = clampBpm(Math.min(l.bpm + 1, finite(st.bpm[1])))
      this.news = `Nearly clean: ${l.bpm} BPM`
    } else if (rate < j.sloppy) {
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
      this.news = !even ? 'Even out the timing to speed up' : rate >= 0.7 ? `+XP, keep going` : 'Holding the tempo'
    }
  }

  private plan(index: number, kind: BarKind): BarPlan {
    this.kinds.set(index, { kind, peek: this.peeking })
    const { bpm, density } = this.level
    const base = { index, phrase: this.phrase, kind, drill: this.drill, bpm, density, peek: this.peeking, review: this.reviewing, root: this.root }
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
