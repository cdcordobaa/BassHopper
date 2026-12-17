/**
 * Gold riffs: short runs of consecutive notes drawn in gold. Each gold note scores double, and
 * nailing a whole run (no misses) kicks in Overdrive (see Scorer).
 *
 * The rule is fixed so every pass of a song has the same gold riffs: the first run starts at
 * note `first`, the next one `every` notes later, and so on. Run lengths cycle 4, 5, 6 so they
 * don't all feel the same. A run that would not fit before the end of the chart is dropped.
 */
export interface GoldOptions {
  /** Index of the first gold note (gives you time to settle in). */
  first?: number
  /** Notes from the start of one run to the start of the next. */
  every?: number
}

const LENGTHS = [4, 5, 6]

export function pickGoldRuns(count: number, opts: GoldOptions = {}): number[][] {
  const first = opts.first ?? 16
  const every = Math.max(8, opts.every ?? 32)
  const runs: number[][] = []
  for (let start = first, k = 0; ; start += every, k++) {
    const len = LENGTHS[k % LENGTHS.length]
    if (start + len > count) break
    runs.push(Array.from({ length: len }, (_, i) => start + i))
  }
  return runs
}

/** Overdrive lasts this many judged notes. */
export const OVERDRIVE_NOTES = 16

/**
 * Fireworks while you are on fire: one every `bars` bars, on the downbeat. Pure so it can be tested:
 * returns true when beat index `beat` (0-based, whole beats) should launch one.
 */
export function fireworkOnBeat(beat: number, beatsPerBar: number, combo: number, bars = 8): boolean {
  return combo >= 10 && beat > 0 && beat % (beatsPerBar * bars) === 0
}
