import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { STRINGS, midiToName } from '../music/notes'
import type { TimedNote } from '../game/chart'
import type { Grade } from '../game/scorer'
import { HighwayFx, TIERS } from './highwayFx'

export interface HighwayState {
  notes: TimedNote[]
  grades: (Grade | null)[]
  /** Visual clock (audio time minus output latency). */
  now: () => number
  beatTimes: number[]
  beatsPerBar: number
  showNames: boolean
  /** Recent hits for the burst effect: lane + time. */
  bursts: { string: number; time: number; grade: Grade }[]
  /** Note idx of gold-riff notes (score double; nail the whole riff for Overdrive). */
  gold?: ReadonlySet<number>
  /** True while Overdrive (double score) is running. */
  overdrive?: () => boolean
  /** Big moments for the visuals: a gold riff nailed. Visual-clock time. */
  events?: { kind: 'riff' | 'milestone'; time: number }[]
}

const LOOKAHEAD = 2.4
const HIT = 0.84
const VANISH = -0.3
/** Notes ringing at least this long (seconds) get a tail. */
const TAIL_MIN = 0.3
/** String thickness at the hit line, low E to G. */
const GAUGE = [6, 4.8, 3.6, 2.6]
const GOLD = '#ffd166'

const Highway3D = lazy(() => import('./Highway3D'))
const VIEW_KEY = 'basshopper.highwayView'

function savedView(): '2d' | '3d' {
  try {
    return localStorage.getItem(VIEW_KEY) === '3d' ? '3d' : '2d'
  } catch {
    return '2d'
  }
}

/** The note highway, flat (canvas) or 3D (three.js), with a switch in the corner that is remembered. */
export function Highway({ state }: { state: React.RefObject<HighwayState> }) {
  const [view, setView] = useState(savedView)
  const choose = useCallback((v: '2d' | '3d') => {
    setView(v)
    try {
      localStorage.setItem(VIEW_KEY, v)
    } catch {
      // Private window: the choice just isn't remembered.
    }
  }, [])
  const fallBack = useCallback(() => choose('2d'), [choose])
  const flat = <Highway2D state={state} />
  return (
    <div className="highway-wrap">
      {view === '3d' ? <Suspense fallback={flat}><Highway3D state={state} onFail={fallBack} /></Suspense> : flat}
      <button className="view-toggle" onClick={() => choose(view === '3d' ? '2d' : '3d')} title="Switch between the flat and the 3D highway">
        {view === '3d' ? '2D' : '3D'}
      </button>
    </div>
  )
}

/** Canvas note highway: 4 strings (E A D G) running toward you, gems carry the fret number. */
function Highway2D({ state }: { state: React.RefObject<HighwayState> }) {
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const cv = canvas.current!
    const g = cv.getContext('2d')!
    const fx = new HighwayFx()
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    let raf = 0
    let last = performance.now()

    const draw = () => {
      raf = requestAnimationFrame(draw)
      const dpr = window.devicePixelRatio || 1
      const W = cv.clientWidth
      const H = cv.clientHeight
      if (cv.width !== W * dpr || cv.height !== H * dpr) {
        cv.width = W * dpr
        cv.height = H * dpr
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.clearRect(0, 0, W, H)

      const s = state.current
      if (!s) return
      const wall = performance.now()
      const dt = Math.min(0.05, (wall - last) / 1000)
      last = wall
      // Animation time keeps running while the game clock waits, so fire and strings stay alive.
      const anim = wall / 1000
      const now = s.now()
      const cx = W / 2
      const laneW = Math.min(W * 0.85, 560) / 4
      const hitY = H * HIT
      const vanishY = H * VANISH
      // depth 0 = hit line, 1 = far end
      const scale = (d: number) => 1 / (1 + 1.6 * d)
      const yAt = (d: number) => vanishY + (hitY - vanishY) * scale(d)
      const xAt = (lane: number, d: number) => cx + (lane - 1.5) * laneW * scale(d)
      const depthOf = (t: number) => (t - now) / LOOKAHEAD
      const dFar = 1
      const dNear = -0.12

      for (const e of fx.sync(s.notes, s.grades, anim)) {
        if (e.kind !== 'hit' || calm) continue
        const perfect = e.grade === 'perfect'
        fx.burst(xAt(e.note.string, 0), hitY, STRINGS[e.note.string].color, perfect ? 34 : 16, laneW * (perfect ? 5 : 3.5))
      }
      fx.step(dt, laneW * 9)
      const tier = fx.tier
      const gold = tier >= 2

      // Downbeat pulse: bright on beat 1 of each bar, fading over the beat.
      let pulse = 0
      for (let i = 0; i < s.beatTimes.length; i += s.beatsPerBar) {
        const age = now - s.beatTimes[i]
        if (age >= 0 && age < 0.6) pulse = Math.max(pulse, Math.exp(-age * 6))
      }

      // Stage lights (combo 25+): beams sweeping down from above the far end.
      if (tier >= 1) {
        g.save()
        g.globalCompositeOperation = 'lighter'
        for (let k = 0; k < 4; k++) {
          const swing = calm ? 0 : Math.sin(anim * 0.7 + k * 1.7) * 0.35
          const ox = cx + (k - 1.5) * W * 0.22
          const len = H * 1.3
          const a = Math.PI / 2 + swing
          const tx = ox + Math.cos(a) * len
          const ty = -20 + Math.sin(a) * len
          const spread = W * 0.09
          const beam = g.createLinearGradient(ox, -20, tx, ty)
          const c = gold ? GOLD : STRINGS[k].color
          beam.addColorStop(0, c + '55')
          beam.addColorStop(1, c + '00')
          g.fillStyle = beam
          g.beginPath()
          g.moveTo(ox - 6, -20)
          g.lineTo(ox + 6, -20)
          g.lineTo(tx + spread, ty)
          g.lineTo(tx - spread, ty)
          g.closePath()
          g.fill()
        }
        g.restore()
      }

      // Road
      g.beginPath()
      g.moveTo(xAt(-0.5, dFar), yAt(dFar))
      g.lineTo(xAt(3.5, dFar), yAt(dFar))
      g.lineTo(xAt(3.5, dNear), yAt(dNear))
      g.lineTo(xAt(-0.5, dNear), yAt(dNear))
      g.closePath()
      const road = g.createLinearGradient(0, yAt(dFar), 0, H)
      road.addColorStop(0, 'rgba(30,22,50,0.2)')
      road.addColorStop(1, `rgba(${40 + pulse * 25},${28 + pulse * 12},${70 + pulse * 40},0.95)`)
      g.fillStyle = road
      g.fill()

      // Lane tint, plus a flash down the lane on a perfect hit
      STRINGS.forEach((str, i) => {
        g.beginPath()
        g.moveTo(xAt(i - 0.5, dFar), yAt(dFar))
        g.lineTo(xAt(i + 0.5, dFar), yAt(dFar))
        g.lineTo(xAt(i + 0.5, dNear), yAt(dNear))
        g.lineTo(xAt(i - 0.5, dNear), yAt(dNear))
        g.closePath()
        g.fillStyle = str.color + '10'
        g.fill()
        if (fx.flash[i] > 0.02) {
          const lane = g.createLinearGradient(0, yAt(0.6), 0, hitY)
          lane.addColorStop(0, str.color + '00')
          lane.addColorStop(1, str.color + hex(fx.flash[i] * 0.45))
          g.fillStyle = lane
          g.fill()
        }
      })
      g.strokeStyle = 'rgba(255,255,255,0.05)'
      g.lineWidth = 1
      for (let i = 0; i <= 4; i++) {
        g.beginPath()
        g.moveTo(xAt(i - 0.5, dFar), yAt(dFar))
        g.lineTo(xAt(i - 0.5, dNear), yAt(dNear))
        g.stroke()
      }

      // Fire along both edges of the road (combo 10+)
      if (tier >= 0) {
        g.save()
        g.globalCompositeOperation = 'lighter'
        const N = 26
        for (const edge of [-0.5, 3.5]) {
          for (let k = 0; k < N; k++) {
            const d = dNear + ((dFar - dNear) * k) / N
            const sc = scale(d)
            const x = xAt(edge, d)
            const y = yAt(d)
            const flicker = calm ? 0.7 : 0.55 + 0.45 * Math.sin(anim * 11 + k * 2.3 + edge) * Math.sin(anim * 7.3 + k)
            const h = laneW * 0.9 * sc * (0.5 + flicker)
            const w = laneW * 0.22 * sc
            const flame = g.createLinearGradient(x, y, x, y - h)
            flame.addColorStop(0, gold ? '#fff3b0cc' : '#ffb703cc')
            flame.addColorStop(0.4, gold ? '#ffd16688' : '#ff4d6d88')
            flame.addColorStop(1, '#ff4d6d00')
            g.fillStyle = flame
            g.beginPath()
            g.moveTo(x - w, y)
            g.quadraticCurveTo(x, y - h * 0.4, x + (flicker - 0.5) * w, y - h)
            g.quadraticCurveTo(x, y - h * 0.4, x + w, y)
            g.closePath()
            g.fill()
          }
        }
        g.restore()
      }

      // Beat lines
      s.beatTimes.forEach((bt, i) => {
        const d = depthOf(bt)
        if (d < dNear || d > dFar) return
        const bar = i % s.beatsPerBar === 0
        g.strokeStyle = bar ? 'rgba(255,255,255,0.3)' : 'rgba(255,255,255,0.08)'
        g.lineWidth = bar ? 2 : 1
        g.beginPath()
        g.moveTo(xAt(-0.5, d), yAt(d))
        g.lineTo(xAt(3.5, d), yAt(d))
        g.stroke()
      })

      // The strings themselves: they shake when you hit a note and go grey when you miss one.
      STRINGS.forEach((str, i) => {
        const amp = fx.wobble[i] * laneW * 0.11
        const dull = fx.dull[i]
        const pts: [number, number][] = []
        for (let k = 0; k <= 40; k++) {
          const d = dNear + ((dFar - dNear) * k) / 40
          const env = Math.exp(-Math.max(0, d) * 3.5)
          const off = calm ? 0 : amp * env * Math.sin(d * 34 - anim * 70) * scale(d)
          pts.push([xAt(i, d) + off, yAt(d)])
        }
        const line = (width: number, style: string) => {
          g.strokeStyle = style
          g.lineWidth = width
          g.beginPath()
          pts.forEach(([x, y], k) => (k ? g.lineTo(x, y) : g.moveTo(x, y)))
          g.stroke()
        }
        const color = dull > 0.05 ? mix(str.color, '#5a5a66', dull) : str.color
        const glow = 0.12 + fx.wobble[i] * 0.4
        line(GAUGE[i] * 3.2, color + hex(glow))
        line(GAUGE[i], color + hex(0.55 + fx.wobble[i] * 0.45))
        // Wound-string sheen on the two thick ones
        if (i < 2) line(GAUGE[i] * 0.3, 'rgba(255,255,255,0.25)')
      })

      // Hit line
      const od = !!s.overdrive?.()
      g.strokeStyle = od ? (calm || Math.floor(anim * 8) % 2 ? '#7ad7ff' : GOLD) : gold ? GOLD : `rgba(255,255,255,${0.6 + pulse * 0.4})`
      g.lineWidth = (od ? 5 : 3) + pulse * (od ? 4 : 2)
      g.beginPath()
      g.moveTo(xAt(-0.5, 0), hitY)
      g.lineTo(xAt(3.5, 0), hitY)
      g.stroke()

      // How soon the next note arrives in each lane: the target ring lights up as it comes.
      const soon = [0, 0, 0, 0]
      for (const n of s.notes) {
        if (s.grades[n.idx] !== null) continue
        const until = n.time - now
        if (until > 0.5) break
        if (until > -0.15) soon[n.string] = Math.max(soon[n.string], 1 - Math.max(0, until) / 0.5)
      }
      STRINGS.forEach((str, i) => {
        const r = laneW * 0.28
        g.save()
        g.shadowColor = str.color
        g.shadowBlur = soon[i] * 25
        g.beginPath()
        g.arc(xAt(i, 0), hitY, r * (1 + soon[i] * 0.12), 0, Math.PI * 2)
        g.strokeStyle = gold ? GOLD : str.color
        g.lineWidth = 3 + soon[i] * 2
        g.stroke()
        g.restore()
        g.fillStyle = `rgba(0,0,0,${0.4 - soon[i] * 0.2})`
        g.fill()
        g.fillStyle = str.color
        g.font = `bold ${laneW * 0.16}px system-ui`
        g.textAlign = 'center'
        g.fillText(str.name, xAt(i, 0), hitY + laneW * 0.55)
      })

      // Tails of long notes: still ahead, or being held right now after a hit
      for (const n of s.notes) {
        const end = n.end ?? n.time
        if (end - n.time < TAIL_MIN) continue
        const grade = s.grades[n.idx]
        const held = grade === 'perfect' || grade === 'good'
        const from = Math.max(held ? 0 : dNear, depthOf(n.time))
        const to = Math.min(dFar, depthOf(end))
        if (to <= from) continue
        const color = grade === 'miss' ? '#555555' : STRINGS[n.string].color
        const sizzle = held && !calm ? 0.25 * Math.sin(anim * 40) : 0
        const w0 = laneW * (0.2 + sizzle * 0.1)
        g.beginPath()
        g.moveTo(xAt(n.string, from) - (w0 * scale(from)) / 2, yAt(from))
        g.lineTo(xAt(n.string, to) - (w0 * scale(to)) / 2, yAt(to))
        g.lineTo(xAt(n.string, to) + (w0 * scale(to)) / 2, yAt(to))
        g.lineTo(xAt(n.string, from) + (w0 * scale(from)) / 2, yAt(from))
        g.closePath()
        g.fillStyle = color + (held ? 'cc' : '66')
        g.fill()
        if (held && from <= 0.01) {
          fx.wobble[n.string] = Math.max(fx.wobble[n.string], 0.45)
          if (!calm && Math.random() < 0.5) fx.burst(xAt(n.string, 0), hitY, color, 1, laneW * 2.5)
        }
      }

      // Gems, far to near so near ones draw on top
      for (let k = s.notes.length - 1; k >= 0; k--) {
        const n = s.notes[k]
        const grade = s.grades[n.idx]
        if (grade === 'perfect' || grade === 'good') continue
        const d = depthOf(n.time)
        if (d > dFar || d < dNear - 0.1) continue
        const sc = scale(d)
        const x = xAt(n.string, d)
        const y = yAt(d)
        const w = laneW * 0.8 * sc
        const h = laneW * 0.42 * sc
        const isGold = grade !== 'miss' && !!s.gold?.has(n.idx)
        const color = grade === 'miss' ? '#555' : isGold ? GOLD : STRINGS[n.string].color
        g.save()
        g.shadowColor = color
        g.shadowBlur = grade === 'miss' ? 0 : (isGold ? 30 : 18) * sc
        g.fillStyle = color
        g.beginPath()
        g.roundRect(x - w / 2, y - h / 2, w, h, h * 0.35)
        g.fill()
        g.restore()
        // Glassy highlight on the top half
        if (grade !== 'miss') {
          g.fillStyle = 'rgba(255,255,255,0.28)'
          g.beginPath()
          g.roundRect(x - w * 0.42, y - h * 0.44, w * 0.84, h * 0.32, h * 0.16)
          g.fill()
        }
        if (isGold) {
          // Gold riff: a lane-coloured rim so you still know the string, and a twinkling star.
          g.strokeStyle = STRINGS[n.string].color
          g.lineWidth = Math.max(1.5, 3 * sc)
          g.beginPath()
          g.roundRect(x - w / 2, y - h / 2, w, h, h * 0.35)
          g.stroke()
          const tw = calm ? 1 : 0.75 + 0.25 * Math.sin(anim * 9 + n.idx)
          star(g, x + w * 0.5, y - h * 0.5, h * 0.42 * tw, '#fff6c8')
        }
        g.fillStyle = '#0d0b14'
        g.textAlign = 'center'
        g.textBaseline = 'middle'
        g.font = `900 ${h * 0.72}px system-ui`
        const label = String(n.fret)
        g.fillText(label, x, y + (s.showNames ? -h * 0.08 : h * 0.04))
        if (s.showNames) {
          g.font = `700 ${h * 0.32}px system-ui`
          g.fillText(midiToName(n.midi, false), x + w * 0.32, y + h * 0.18)
        }
        g.textBaseline = 'alphabetic'
      }

      // Hit bursts: a ring, plus a white shockwave on a perfect
      for (const b of s.bursts) {
        const age = now - b.time
        if (age < 0 || age > 0.45) continue
        const p = age / 0.45
        g.beginPath()
        g.arc(xAt(b.string, 0), hitY, laneW * (0.3 + p * 0.55), 0, Math.PI * 2)
        g.strokeStyle = b.grade === 'perfect' ? `rgba(255,255,255,${1 - p})` : `rgba(255,220,120,${1 - p})`
        g.lineWidth = 6 * (1 - p)
        g.stroke()
        if (b.grade === 'perfect') {
          g.beginPath()
          g.ellipse(xAt(b.string, 0), hitY, laneW * (0.4 + p * 1.6), laneW * (0.12 + p * 0.4), 0, 0, Math.PI * 2)
          g.strokeStyle = `rgba(255,255,255,${0.6 * (1 - p)})`
          g.lineWidth = 2
          g.stroke()
        }
      }

      // Sparks
      if (fx.sparks.length) {
        g.save()
        g.globalCompositeOperation = 'lighter'
        for (const p of fx.sparks) {
          const a = p.life / p.max
          g.fillStyle = p.color + hex(a)
          g.beginPath()
          g.arc(p.x, p.y, p.size * (0.5 + a * 0.5), 0, Math.PI * 2)
          g.fill()
        }
        g.restore()
      }

      // Combo break: a red glow from the bottom edge
      if (fx.broke > 0.02) {
        const edge = g.createLinearGradient(0, H, 0, H * 0.6)
        edge.addColorStop(0, `rgba(255,77,109,${fx.broke * 0.5})`)
        edge.addColorStop(1, 'rgba(255,77,109,0)')
        g.fillStyle = edge
        g.fillRect(0, H * 0.6, W, H * 0.4)
      }

      // Tier call-out
      const since = anim - fx.tierAt
      if (tier >= 0 && since < 1.4) {
        const p = since / 1.4
        const size = laneW * (0.45 + Math.min(1, since * 6) * 0.15)
        g.save()
        g.globalAlpha = p < 0.7 ? 1 : 1 - (p - 0.7) / 0.3
        g.font = `900 ${size}px system-ui`
        g.textAlign = 'center'
        g.shadowColor = gold ? GOLD : '#ff4d6d'
        g.shadowBlur = 30
        g.fillStyle = '#fff'
        g.fillText(TIERS[tier].name, cx, H * 0.32 - p * 20)
        g.restore()
      }
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [state])

  return <canvas ref={canvas} className="highway" />
}

/** 0..1 as a two-digit hex alpha suffix. */
function hex(a: number): string {
  return Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, '0')
}

/** Blends two #rrggbb colours (t = 0 gives a, 1 gives b). */
function mix(a: string, b: string, t: number): string {
  const c = (s: string, i: number) => parseInt(s.slice(1 + i * 2, 3 + i * 2), 16)
  return '#' + [0, 1, 2].map((i) => Math.round(c(a, i) + (c(b, i) - c(a, i)) * t).toString(16).padStart(2, '0')).join('')
}

/** A four-pointed sparkle centred on (x, y). */
function star(g: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  g.save()
  g.fillStyle = color
  g.shadowColor = color
  g.shadowBlur = r * 2
  g.beginPath()
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4
    const rr = i % 2 ? r * 0.28 : r
    g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr)
  }
  g.closePath()
  g.fill()
  g.restore()
}
