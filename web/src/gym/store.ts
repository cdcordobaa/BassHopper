import type { Backing, DrumStyle } from '../audio/band'
import { STAGES, notesPerSec, type GymLevel } from './coach'
import { DRILLS, type DrillId } from './drills'

const KEY = 'basshopper.gym'

export interface GymDay {
  seconds: number
  /** Fastest clean notes-per-second that day. */
  peakRate: number
}

export interface GymSettings {
  /** 'ladder': climb the stages (recommended). 'free': your own drill mix, everything on. */
  mode: 'ladder' | 'free'
  /** Drills for free mode. */
  drills: DrillId[]
  backing: Extract<Backing, 'click' | 'drums'>
  style: DrumStyle
  rookie: boolean
  /** Minutes of playing between stretch breaks; 0 = off. */
  breakEvery: number
}

export interface GymRecords {
  settings: GymSettings
  /** Where the last free-mode workout peaked: the next one starts a little under it. */
  last: GymLevel | null
  /** The ladder stage you're on, and the tempo you'd reached in it. */
  stage: number
  stageBpm: number | null
  /** Highest stage ever reached. */
  topStage: number
  best: GymLevel | null
  bestCombo: number
  days: Record<string, GymDay>
}

const DEFAULTS: GymRecords = {
  settings: { mode: 'ladder', drills: DRILLS.map((d) => d.id), backing: 'drums', style: 'rock', rookie: true, breakEvery: 12 },
  last: null,
  stage: 0,
  stageBpm: null,
  topStage: 0,
  best: null,
  bestCombo: 0,
  days: {},
}

export function loadGym(): GymRecords {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return structuredClone(DEFAULTS)
    const r = JSON.parse(raw) as Partial<GymRecords>
    const settings = { ...DEFAULTS.settings, ...r.settings }
    settings.drills = settings.drills.filter((id) => DRILLS.some((d) => d.id === id))
    if (!settings.drills.length) settings.drills = DEFAULTS.settings.drills
    return { ...structuredClone(DEFAULTS), ...r, settings }
  } catch {
    return structuredClone(DEFAULTS)
  }
}

export function saveGym(r: GymRecords) {
  try {
    localStorage.setItem(KEY, JSON.stringify(r))
  } catch {
    // Storage full or blocked: records just don't persist.
  }
}

/** 75 → "1:15". */
export function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export const today = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/**
 * Where the next ladder workout starts: your stage, a touch under the tempo you'd reached
 * (skill settles between sessions, and the first minutes double as a warm-up).
 */
export function startPoint(r: GymRecords): { stage: number; bpm: number } {
  const stage = Math.max(0, Math.min(STAGES.length - 1, r.stage))
  const from = STAGES[stage].bpm[0]
  return { stage, bpm: r.stageBpm === null ? from : Math.max(from, Math.round(r.stageBpm * 0.92)) }
}

/** Free mode starts a little under the last free-mode peak; first time, 60 BPM. */
export function freeStartBpm(r: GymRecords): number {
  return r.last ? Math.max(50, Math.round(r.last.bpm * 0.9)) : 60
}

/** Folds one stretch of playing into the records. Pure: returns the new records. */
export function recordStretch(
  r: GymRecords,
  s: { seconds: number; peak: GymLevel | null; maxCombo: number; ladder?: { stage: number; bpm: number; top: number } },
  date = today(),
): GymRecords {
  const ladder = s.ladder
    ? { stage: s.ladder.stage, stageBpm: s.ladder.bpm, topStage: Math.max(r.topStage, s.ladder.top) }
    : {}
  const day = r.days[date] ?? { seconds: 0, peakRate: 0 }
  const peakRate = s.peak ? Math.max(day.peakRate, notesPerSec(s.peak)) : day.peakRate
  const best = s.peak && (!r.best || notesPerSec(s.peak) > notesPerSec(r.best)) ? s.peak : r.best
  return {
    ...r,
    last: s.ladder ? r.last : (s.peak ?? r.last),
    ...ladder,
    best,
    bestCombo: Math.max(r.bestCombo, s.maxCombo),
    days: { ...r.days, [date]: { seconds: day.seconds + s.seconds, peakRate } },
  }
}

/** The last `n` days, oldest first, for the little history chart. */
export function lastDays(r: GymRecords, n = 7, now = new Date()): { date: string; day: GymDay }[] {
  const out: { date: string; day: GymDay }[] = []
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(now)
    d.setDate(d.getDate() - i)
    const key = today(d)
    out.push({ date: key, day: r.days[key] ?? { seconds: 0, peakRate: 0 } })
  }
  return out
}
