import * as THREE from 'three'

/**
 * The big-show effects for the 3D highway: fireworks in the sky behind the neck, and the
 * metal horns that rise beside the stage while you're on fire. Everything is pooled: no
 * allocations per frame.
 */

const MAX_FW = 2400
const ROCKETS = 10
const PALETTES = [
  ['#ffd166', '#fff3c4', '#ff9f1c'],
  ['#ff4d6d', '#ffb3c1', '#ffffff'],
  ['#7ad7ff', '#c4f1ff', '#ffffff'],
  ['#b388ff', '#e0ccff', '#ff7af6'],
  ['#4fe3a4', '#c8ffe6', '#ffd166'],
].map((p) => p.map((c) => new THREE.Color(c)))

export class Fireworks {
  readonly points: THREE.Points
  private pos = new Float32Array(MAX_FW * 3)
  private col = new Float32Array(MAX_FW * 3)
  private vel = new Float32Array(MAX_FW * 3)
  private base = new Float32Array(MAX_FW * 3)
  private life = new Float32Array(MAX_FW)
  private max = new Float32Array(MAX_FW).fill(1)
  private next = 0
  private geo = new THREE.BufferGeometry()
  private mat: THREE.PointsMaterial
  private rockets = Array.from({ length: ROCKETS }, () => ({ on: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, fuse: 0, palette: 0 }))
  private rocketNext = 0
  private launches = 0
  private readonly calm: boolean
  private readonly trail = new THREE.Color('#ffe2a8')

  constructor(glow: THREE.Texture, calm: boolean) {
    this.calm = calm
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3))
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3))
    this.mat = new THREE.PointsMaterial({
      size: 0.55,
      map: glow,
      vertexColors: true,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    })
    this.points = new THREE.Points(this.geo, this.mat)
    this.points.frustumCulled = false
  }

  /** Sends up `count` rockets, spread across the sky behind the neck. */
  launch(count: number, far: number) {
    for (let i = 0; i < count; i++) {
      const r = this.rockets[this.rocketNext]
      this.rocketNext = (this.rocketNext + 1) % ROCKETS
      const k = this.launches++
      // Spread deterministically left/right/centre so a volley fans out.
      const lane = ((k * 7) % 5) - 2
      r.on = true
      r.x = lane * 6 + (Math.random() - 0.5) * 3
      r.y = 0
      r.z = -far * (0.55 + Math.random() * 0.35)
      r.vx = -lane * 0.4
      r.vy = 13 + Math.random() * 4
      r.fuse = 0.75 + Math.random() * 0.35 + i * 0.12
      r.palette = k % PALETTES.length
    }
  }

  step(dt: number) {
    for (const r of this.rockets) {
      if (!r.on) continue
      r.fuse -= dt
      r.vy -= 6 * dt
      r.x += r.vx * dt
      r.y += r.vy * dt
      if (!this.calm) this.spawn(r.x, r.y, r.z, (Math.random() - 0.5) * 0.6, -1 - Math.random(), 0, this.trail, 0.35 + Math.random() * 0.25)
      if (r.fuse <= 0) {
        r.on = false
        this.explode(r.x, r.y, r.z, PALETTES[r.palette])
      }
    }
    const { pos, vel, col, base, life, max } = this
    const drag = Math.exp(-dt * 1.4)
    for (let k = 0; k < MAX_FW; k++) {
      const o = k * 3
      if (life[k] <= 0) {
        col[o] = col[o + 1] = col[o + 2] = 0
        continue
      }
      life[k] -= dt
      vel[o] *= drag
      vel[o + 1] = vel[o + 1] * drag - 3.2 * dt
      vel[o + 2] *= drag
      pos[o] += vel[o] * dt
      pos[o + 1] += vel[o + 1] * dt
      pos[o + 2] += vel[o + 2] * dt
      const t = Math.max(0, life[k] / max[k])
      // Crackle as they fade
      const a = t * (t < 0.35 ? 0.6 + 0.4 * Math.sin(k + life[k] * 60) : 1)
      col[o] = base[o] * a
      col[o + 1] = base[o + 1] * a
      col[o + 2] = base[o + 2] * a
    }
    this.geo.attributes.position.needsUpdate = true
    this.geo.attributes.color.needsUpdate = true
  }

  dispose() {
    this.geo.dispose()
    this.mat.dispose()
  }

  private explode(x: number, y: number, z: number, palette: THREE.Color[]) {
    const n = this.calm ? 50 : 170
    const speed = 7 + Math.random() * 3
    for (let i = 0; i < n; i++) {
      // Even-ish sphere: golden-angle spiral, so the burst reads as a clean ball.
      const u = 1 - (2 * (i + 0.5)) / n
      const ring = Math.sqrt(1 - u * u)
      const a = i * 2.399963
      const v = speed * (0.85 + Math.random() * 0.3)
      this.spawn(x, y, z, Math.cos(a) * ring * v, u * v, Math.sin(a) * ring * v * 0.6, palette[i % palette.length], 1.4 + Math.random() * 0.8)
    }
  }

  private spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, c: THREE.Color, life: number) {
    const k = this.next
    this.next = (this.next + 1) % MAX_FW
    const o = k * 3
    this.pos[o] = x
    this.pos[o + 1] = y
    this.pos[o + 2] = z
    this.vel[o] = vx
    this.vel[o + 1] = vy
    this.vel[o + 2] = vz
    this.base[o] = c.r
    this.base[o + 1] = c.g
    this.base[o + 2] = c.b
    this.life[k] = this.max[k] = life
  }
}

/** The metal horns: a glowing hand, index and little finger up, beside the stage. */
export class Horns {
  readonly group = new THREE.Group()
  private sides: { hand: THREE.Sprite; glow: THREE.Sprite; mat: THREE.SpriteMaterial; glowMat: THREE.SpriteMaterial; tex: THREE.CanvasTexture; rise: number; x: number }[]

  constructor(glow: THREE.Texture, neckW: number) {
    this.sides = [-1, 1].map((side) => {
      const tex = hornsTexture(side > 0)
      const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false, fog: false })
      const hand = new THREE.Sprite(mat)
      hand.scale.set(2.6, 3.2, 1)
      const glowMat = new THREE.SpriteMaterial({ map: glow, color: '#ff7a2f', blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, toneMapped: false, fog: false, opacity: 0 })
      const g = new THREE.Sprite(glowMat)
      g.scale.setScalar(6)
      this.group.add(g, hand)
      return { hand, glow: g, mat, glowMat, tex, rise: 0, x: side * (neckW / 2 + 3.4) }
    })
  }

  /**
   * want: how many hands should be up (0, 1 or 2). Hands rise slowly and drop fast (a miss).
   * beat: 0..1 pulse on each beat, for the pump. color: the current flame colour.
   */
  step(dt: number, want: number, beat: number, color: THREE.Color, anim: number, calm: boolean) {
    this.sides.forEach((s, i) => {
      // The left hand comes first; the right one joins at the higher tier.
      const up = (i === 0 ? want >= 1 : want >= 2) ? 1 : 0
      s.rise = up > s.rise ? Math.min(1, s.rise + dt * 1.6) : Math.max(0, s.rise - dt * 4)
      const visible = s.rise > 0.001
      s.hand.visible = s.glow.visible = visible
      if (!visible) return
      const ease = 1 - (1 - s.rise) ** 3
      const pump = calm ? 0 : beat
      const y = -3 + ease * 5.2 + pump * 0.35
      const sway = calm ? 0 : Math.sin(anim * 1.3 + i * 2) * 0.12
      s.hand.position.set(s.x + sway, y, -5.5)
      s.hand.scale.set(2.6 * (1 + pump * 0.12), 3.2 * (1 + pump * 0.12), 1)
      s.mat.rotation = (i === 0 ? 0.12 : -0.12) + sway * 0.3
      s.mat.opacity = ease
      s.mat.color.copy(color).lerp(WHITE, 0.55)
      s.glow.position.set(s.x + sway, y - 0.2, -5.6)
      s.glowMat.color.copy(color)
      s.glowMat.opacity = ease * (0.55 + pump * 0.45)
    })
  }

  dispose() {
    for (const s of this.sides) {
      s.tex.dispose()
      s.mat.dispose()
      s.glowMat.dispose()
    }
  }
}

const WHITE = new THREE.Color('#ffffff')

/** Draws the horns hand (palm facing you): index and little finger up, thumb over the folded two. */
function hornsTexture(mirror: boolean): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = 256
  c.height = 320
  const g = c.getContext('2d')!
  if (mirror) {
    g.translate(c.width, 0)
    g.scale(-1, 1)
  }
  const pill = (x: number, y: number, w: number, h: number, r: number) => {
    g.beginPath()
    g.roundRect(x, y, w, h, r)
    g.fill()
  }
  g.shadowColor = '#ffffff'
  g.shadowBlur = 18
  g.fillStyle = '#ffffff'
  // Wrist and palm
  pill(78, 250, 100, 70, 20)
  pill(56, 150, 150, 130, 44)
  // Little finger (left) and index (right), raised
  pill(56, 40, 36, 140, 18)
  pill(160, 10, 40, 170, 20)
  // Middle and ring folded: knuckles across the top of the palm
  pill(96, 128, 30, 46, 15)
  pill(126, 122, 32, 52, 16)
  // Thumb across the folded fingers
  g.save()
  g.translate(200, 236)
  g.rotate(-2.55)
  pill(0, -16, 112, 34, 17)
  g.restore()
  // Shade lines so the folded fingers read
  g.shadowBlur = 0
  g.strokeStyle = 'rgba(13,11,20,0.55)'
  g.lineWidth = 5
  g.lineCap = 'round'
  for (const [x0, y0, x1, y1] of [
    [126, 132, 126, 172],
    [158, 128, 158, 176],
    [94, 182, 196, 200],
  ]) {
    g.beginPath()
    g.moveTo(x0, y0)
    g.lineTo(x1, y1)
    g.stroke()
  }
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}
