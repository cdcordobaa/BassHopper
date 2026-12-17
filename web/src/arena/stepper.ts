import type { Difficulty } from './difficulty'
import type { LoopRange } from './sync'

/**
 * Step-through practice: the song cut into chunks of N bars. You loop a chunk until you've played
 * it cleanly enough (X passes at Y% or better), then move on to the next one.
 */
export interface Practice {
  /** Bars per chunk, 1–16. */
  bars: number
  /** Clean passes needed before a chunk counts as cleared. */
  passes: number
  /** Accuracy (0–1) a pass needs to count as clean. */
  minAccuracy: number
  /** First bar to practice (1-based). */
  startBar: number
  /** Move to the next chunk by itself once this one is cleared. */
  autoAdvance: boolean
}

export const MAX_CHUNK_BARS = 16

export function defaultPractice(difficulty: Difficulty, startBar = 1): Practice {
  return { bars: 4, passes: 1, minAccuracy: difficulty === 'rookie' ? 0.8 : 0.9, startBar, autoAdvance: true }
}

/** Clamps every field to something playable (settings come from inputs and storage). */
export function cleanPractice(p: Practice, totalBars: number): Practice {
  const int = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(Number.isFinite(v) ? v : lo)))
  return {
    bars: int(p.bars, 1, MAX_CHUNK_BARS),
    passes: int(p.passes, 1, 10),
    minAccuracy: Math.min(1, Math.max(0.3, Number.isFinite(p.minAccuracy) ? p.minAccuracy : 0.9)),
    startBar: int(p.startBar, 1, Math.max(1, totalBars)),
    autoAdvance: p.autoAdvance,
  }
}

/**
 * The chunks from startBar to the end of the song, N bars each (the last one may be shorter).
 * Chunks with no notes to play (a silent intro, a break) are left out: there's nothing to clear.
 */
export function chunkRanges(lengthBeats: number, beatsPerBar: number, p: Pick<Practice, 'bars' | 'startBar'>, noteBeats: readonly number[]): LoopRange[] {
  const out: LoopRange[] = []
  const size = p.bars * beatsPerBar
  for (let start = (p.startBar - 1) * beatsPerBar; start < lengthBeats; start += size) {
    const end = Math.min(lengthBeats, start + size)
    if (!noteBeats.some((t) => t >= start && t < end)) continue
    const a = start / beatsPerBar + 1
    const b = Math.ceil(end / beatsPerBar)
    out.push({ name: a === b ? `Bar ${a}` : `Bars ${a}–${b}`, startBeat: start, endBeat: end })
  }
  return out
}

/** Which chunk holds this beat (the first one at or after it, if it falls in a gap). */
export function chunkAt(chunks: readonly LoopRange[], beat: number): number {
  const i = chunks.findIndex((c) => beat < c.endBeat)
  return i < 0 ? Math.max(0, chunks.length - 1) : i
}

export interface StepState {
  /** Current chunk. */
  index: number
  /** Clean passes so far on the current chunk. */
  clean: number
  /** Passes played on the current chunk. */
  tries: number
  /** Per chunk: passes it took to clear it (null = not cleared yet, e.g. skipped). */
  took: (number | null)[]
}

export function startSteps(count: number, index = 0): StepState {
  return { index: Math.min(Math.max(0, index), Math.max(0, count - 1)), clean: 0, tries: 0, took: Array<number | null>(count).fill(null) }
}

/** Records a finished pass. `cleared` is true the moment the chunk meets the rule. */
export function recordPass(s: StepState, accuracy: number, p: Pick<Practice, 'passes' | 'minAccuracy'>): { state: StepState; cleared: boolean } {
  const tries = s.tries + 1
  const clean = accuracy >= p.minAccuracy - 1e-9 ? s.clean + 1 : s.clean
  const cleared = clean >= p.passes && s.took[s.index] === null
  const took = cleared ? s.took.map((t, i) => (i === s.index ? tries : t)) : s.took
  return { state: { ...s, clean, tries, took }, cleared }
}

/** Moves to another chunk (clamped), with a fresh pass count. */
export function goTo(s: StepState, index: number): StepState {
  return { ...s, index: Math.min(Math.max(0, index), s.took.length - 1), clean: 0, tries: 0 }
}

export interface StepSummary {
  chunks: number
  cleared: number
  /** Passes it took per cleared chunk, in order (null where skipped). */
  took: (number | null)[]
  /** The cleared chunks that took the most passes (worth another look), up to three. */
  hardest: number[]
}

export function stepSummary(s: StepState): StepSummary {
  const cleared = s.took.filter((t) => t !== null).length
  const hardest = s.took
    .map((t, i) => ({ t, i }))
    .filter((x): x is { t: number; i: number } => x.t !== null && x.t > 1)
    .sort((a, b) => b.t - a.t || a.i - b.i)
    .slice(0, 3)
    .map((x) => x.i)
  return { chunks: s.took.length, cleared, took: s.took, hardest }
}
