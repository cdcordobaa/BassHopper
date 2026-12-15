import type { StringIndex } from '../music/notes'

/** A fretted position in a drill: which string, which fret. */
export interface Pos {
  string: StringIndex
  fret: number
}

export type DrillId =
  | 'one' | 'trill' | 'pedal' | 'open' | 'two' | 'fifths' | 'riffs'
  | 'spider' | 'swaps' | 'skips' | 'octaves' | 'penta' | 'major' | 'shift'

export interface Drill {
  id: DrillId
  name: string
  /** What it trains, one short line. */
  trains: string
  /** Lowest and highest base fret the shape fits at. */
  minPos: number
  maxPos: number
  /** One full cycle of the drill at base fret `p`; `variant` picks among versions (finger orders…). */
  cycle: (p: number, variant: number) => Pos[]
}

const S = [0, 1, 2, 3] as const satisfies readonly StringIndex[]
const up = (frets: number[], s: StringIndex): Pos[] => frets.map((fret) => ({ string: s, fret }))

/** Finger orders, leaning toward the 3rd and 4th fingers (the weak ones). */
export const SWAPS: number[][] = [
  [1, 3, 2, 4],
  [1, 4, 2, 3],
  [2, 4, 1, 3],
  [3, 4, 1, 2],
  [1, 3, 4, 2],
  [4, 2, 3, 1],
  [2, 3, 4, 1],
  [3, 1, 4, 2],
]

/** Finger pairs for trills: the weak 3rd and 4th fingers get most of the work. */
export const TRILL_PAIRS: [number, number][] = [[1, 2], [1, 3], [2, 4], [3, 4], [1, 4], [2, 3]]

/**
 * Short original grooves, as [string offset, fret offset] from a root under finger 1.
 * Built from root, minor 3rd, 4th, 5th, flat 7th and octave, the notes most bass lines use.
 */
export const RIFFS: [number, number][][] = [
  [[0, 0], [0, 0], [2, 2], [0, 0], [1, 2], [1, 2], [2, 0], [1, 2]],
  [[0, 0], [0, 3], [1, 0], [1, 2], [2, 0], [1, 2], [1, 0], [0, 3]],
  [[0, 0], [0, 0], [0, 3], [0, 0], [1, 0], [0, 3], [0, 0], [1, 2]],
  [[0, 0], [1, 2], [2, 2], [1, 2], [0, 0], [1, 0], [1, 2], [0, 0]],
  [[0, 0], [2, 2], [2, 0], [1, 2], [1, 0], [0, 3], [0, 0], [0, 0]],
  [[0, 0], [0, 3], [0, 0], [1, 0], [0, 0], [1, 2], [1, 0], [0, 3]],
]

export const DRILLS: Drill[] = [
  {
    id: 'one',
    name: 'One string',
    trains: '1-2-3-4 and back, one string at a time',
    minPos: 1,
    maxPos: 9,
    // Each appearance moves to the next string: E, A, D, G.
    cycle: (p, v) => {
      const s = (v % 4) as StringIndex
      return up([p, p + 1, p + 2, p + 3, p + 3, p + 2, p + 1, p], s)
    },
  },
  {
    id: 'trill',
    name: 'Trills',
    trains: 'two fingers trading quickly, building the weak ones',
    minPos: 1,
    maxPos: 9,
    cycle: (p, v) => {
      const [a, b] = TRILL_PAIRS[v % TRILL_PAIRS.length]
      const s = (v % 4) as StringIndex
      return up([a, b, a, b, a, b, a, b].map((f) => p + f - 1), s)
    },
  },
  {
    id: 'pedal',
    name: 'Anchor finger',
    trains: 'finger 1 stays home while the others reach',
    minPos: 1,
    maxPos: 9,
    cycle: (p, v) => up([p, p + 1, p, p + 2, p, p + 3, p, p + 2], (v % 4) as StringIndex),
  },
  {
    id: 'open',
    name: 'Open & fretted',
    trains: 'open strings between fretted notes, keeping the hand in place',
    minPos: 1,
    maxPos: 9,
    cycle: (p, v) => up([0, p, 0, p + 1, 0, p + 2, 0, p + 3], (v % 4) as StringIndex),
  },
  {
    id: 'fifths',
    name: 'Root, fifth, octave',
    trains: 'the shape under most bass lines',
    minPos: 1,
    maxPos: 9,
    cycle: (p, v) => {
      const lo = (v % 2) as StringIndex
      const r = { string: lo, fret: p }
      const fifth = { string: (lo + 1) as StringIndex, fret: p + 2 }
      const oct = { string: (lo + 2) as StringIndex, fret: p + 2 }
      return [r, fifth, oct, fifth, r, r, fifth, oct]
    },
  },
  {
    id: 'riffs',
    name: 'Little riffs',
    trains: 'short grooves that sound like real bass lines',
    minPos: 1,
    maxPos: 9,
    cycle: (p, v) => {
      const lo = Math.floor(v / RIFFS.length) % 2
      return RIFFS[v % RIFFS.length].map(([ds, df]) => ({ string: (lo + ds) as StringIndex, fret: p + df }))
    },
  },
  {
    id: 'two',
    name: 'Two strings',
    trains: 'crossing to the next string without losing the shape',
    minPos: 1,
    maxPos: 9,
    // E and A, then D and G: up on the low string, up on the high, back down.
    cycle: (p, v) => {
      const lo = (v % 2 === 0 ? 0 : 2) as StringIndex
      const hi = (lo + 1) as StringIndex
      return [
        ...up([p, p + 1, p + 2, p + 3], lo),
        ...up([p, p + 1, p + 2, p + 3], hi),
        ...up([p + 3, p + 2, p + 1, p], hi),
        ...up([p + 3, p + 2, p + 1, p], lo),
      ]
    },
  },
  {
    id: 'spider',
    name: 'Spider',
    trains: 'one finger per fret, all four fingers',
    minPos: 1,
    maxPos: 9,
    // 1-2-3-4 up the strings, 4-3-2-1 back down.
    cycle: (p) => [
      ...S.flatMap((s) => up([p, p + 1, p + 2, p + 3], s)),
      ...[...S].reverse().flatMap((s) => up([p + 3, p + 2, p + 1, p], s)),
    ],
  },
  {
    id: 'swaps',
    name: 'Finger swaps',
    trains: 'finger independence, weak fingers 3 and 4',
    minPos: 1,
    maxPos: 9,
    cycle: (p, v) => {
      const order = SWAPS[v % SWAPS.length].map((f) => p + f - 1)
      return [...S.flatMap((s) => up(order, s)), ...[...S].reverse().flatMap((s) => up(order, s))]
    },
  },
  {
    id: 'skips',
    name: 'String skips',
    trains: 'plucking hand crossing over a string',
    minPos: 1,
    maxPos: 9,
    // Chromatic 1-2-3-4, bouncing between E and D, then A and G.
    cycle: (p) => {
      const out: Pos[] = []
      for (const [lo, hi] of [[0, 2], [1, 3]] as const) {
        for (let f = 0; f < 4; f++) out.push({ string: lo, fret: p + f }, { string: hi, fret: p + f })
        for (let f = 3; f >= 0; f--) out.push({ string: hi, fret: p + f }, { string: lo, fret: p + f })
      }
      return out
    },
  },
  {
    id: 'octaves',
    name: 'Octaves',
    trains: 'the octave shape and big string jumps',
    minPos: 1,
    maxPos: 8,
    // Root (finger 1) and octave (finger 4) two strings up, walking up and back.
    cycle: (p) => {
      const out: Pos[] = []
      for (const lo of [0, 1] as const) {
        const hi = (lo + 2) as StringIndex
        for (const k of [0, 1, 2, 3, 2, 1]) out.push({ string: lo, fret: p + k }, { string: hi, fret: p + k + 2 })
      }
      return out
    },
  },
  {
    id: 'penta',
    name: 'Minor pentatonic',
    trains: 'the box shape every bass line lives in',
    minPos: 2,
    maxPos: 9,
    // Root on E, finger 1. Up the box and back.
    cycle: (r) => {
      const box: Pos[] = [
        { string: 0, fret: r }, { string: 0, fret: r + 3 },
        { string: 1, fret: r }, { string: 1, fret: r + 2 },
        { string: 2, fret: r }, { string: 2, fret: r + 2 },
        { string: 3, fret: r }, { string: 3, fret: r + 2 },
      ]
      return [...box, ...box.slice(1, -1).reverse()]
    },
  },
  {
    id: 'major',
    name: 'Major scale',
    trains: 'four fingers in one position, three notes a string',
    minPos: 3,
    maxPos: 9,
    // Root on E with finger 2; spans frets r-1..r+2.
    cycle: (r) => {
      const scale: Pos[] = [
        { string: 0, fret: r }, { string: 0, fret: r + 2 },
        { string: 1, fret: r - 1 }, { string: 1, fret: r }, { string: 1, fret: r + 2 },
        { string: 2, fret: r - 1 }, { string: 2, fret: r + 1 }, { string: 2, fret: r + 2 },
      ]
      return [...scale, ...scale.slice(1, -1).reverse()]
    },
  },
  {
    id: 'shift',
    name: 'Shifts',
    trains: 'moving the whole hand up and down the neck',
    minPos: 1,
    maxPos: 7,
    // 1-2-3-4 on one string, shifting up a fret each time, then back down.
    cycle: (p, v) => {
      const s = (v % 2 === 0 ? 1 : 2) as StringIndex
      const out: Pos[] = []
      for (const k of [0, 1, 2, 3]) out.push(...up([p + k, p + k + 1, p + k + 2, p + k + 3], s))
      for (const k of [3, 2, 1, 0]) out.push(...up([p + k + 3, p + k + 2, p + k + 1, p + k], s))
      return out
    },
  },
]

export const findDrill = (id: DrillId): Drill => DRILLS.find((d) => d.id === id) ?? DRILLS[0]

/** Spreads appearances of a drill around the neck (low, high, middle…) inside its range. */
export function positionFor(drill: Drill, appearance: number, range?: readonly [number, number]): number {
  const lo = Math.max(drill.minPos, range?.[0] ?? drill.minPos)
  const hi = Math.max(lo, Math.min(drill.maxPos, range?.[1] ?? drill.maxPos))
  const spots = [0, 0.75, 0.35, 1, 0.15, 0.55]
  const f = spots[appearance % spots.length]
  return Math.round(lo + f * (hi - lo))
}

/**
 * An endless stream of positions for one drill: keeps cycling the shape and hands out as many
 * notes as each bar asks for, continuing where the last bar stopped.
 */
export class DrillStream {
  readonly drill: Drill
  readonly pos: number
  readonly variant: number
  private buf: Pos[] = []
  private i = 0

  constructor(drill: Drill, pos: number, variant: number) {
    this.drill = drill
    this.pos = pos
    this.variant = variant
  }

  take(n: number): Pos[] {
    const out: Pos[] = []
    while (out.length < n) {
      if (this.i >= this.buf.length) {
        this.buf = this.drill.cycle(this.pos, this.variant)
        this.i = 0
      }
      out.push(this.buf[this.i++])
    }
    return out
  }
}
