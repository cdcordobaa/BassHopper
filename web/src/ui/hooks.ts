import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { engine } from '../audio/engine'
import type { NoteEvent, PitchFrame } from '../audio/NoteTracker'
import { createDeviceSource } from '../audio/sources'
import type { InputKind } from '../audio/InputSource'

/** Re-renders whenever the engine's connection or profile changes. */
export function useEngine() {
  useSyncExternalStore((fn) => engine.onStatus(fn), engine.getVersion)
  return engine
}

/** Latest pitch frame, sampled once per animation frame. */
export function useLatestFrame(): PitchFrame | null {
  const [frame, setFrame] = useState<PitchFrame | null>(null)
  useEffect(() => {
    let raf = 0
    const loop = () => {
      setFrame(engine.lastFrame)
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [])
  return frame
}

/** The note currently ringing (from the tracker), or null. */
export function useCurrentNote(): number | null {
  const [midi, setMidi] = useState<number | null>(null)
  useNoteEvents((e) => setMidi(e.type === 'on' ? e.midi : null))
  return midi
}

export function useNoteEvents(fn: (e: NoteEvent) => void) {
  const ref = useRef(fn)
  ref.current = fn
  useEffect(() => engine.onNote((e) => ref.current(e)), [])
}

interface LastInput {
  kind: Exclude<InputKind, 'file'>
  deviceId?: string
  label: string
}

const LAST_KEY = 'bh.lastInput'

export function rememberInput(i: LastInput) {
  localStorage.setItem(LAST_KEY, JSON.stringify(i))
}

export function lastInput(): LastInput | null {
  try {
    return JSON.parse(localStorage.getItem(LAST_KEY) ?? 'null') as LastInput | null
  } catch {
    return null
  }
}

let reconnecting: Promise<boolean> | null = null

/** Connects the last input used. Calls while one is in flight share it. */
export function reconnectLast(): Promise<boolean> {
  if (engine.source) return Promise.resolve(true)
  if (reconnecting) return reconnecting
  const last = lastInput()
  if (!last) return Promise.resolve(false)
  reconnecting = engine
    .connect(createDeviceSource(last.kind, last.deviceId, last.label))
    .then(() => engine.source !== null)
    .finally(() => {
      reconnecting = null
    })
  return reconnecting
}

/**
 * On page load: reconnect the last input with no click, if the browser already lets this page
 * use the mic (so a refresh doesn't mean setting up again). Never triggers a permission prompt.
 */
export async function autoReconnect(): Promise<void> {
  if (engine.source || !lastInput()) return
  try {
    const p = await navigator.permissions.query({ name: 'microphone' as PermissionName })
    if (p.state !== 'granted') return
  } catch {
    // No way to ask without prompting: leave it to the Connect button.
    return
  }
  // Browsers may keep audio paused until the first click or key press; resume it then.
  const wake = () => {
    void engine.ctx?.resume()
    window.removeEventListener('pointerdown', wake)
    window.removeEventListener('keydown', wake)
  }
  window.addEventListener('pointerdown', wake)
  window.addEventListener('keydown', wake)
  await reconnectLast()
}
