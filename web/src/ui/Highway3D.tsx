import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { STRINGS, midiToName } from '../music/notes'
import type { HighwayState } from './Highway'
import { HighwayFx, TIERS } from './highwayFx'

const LOOKAHEAD = 2.4
/** World units of neck per LOOKAHEAD seconds. */
const LEN = 34
const LANE = 1.15
const NECK_W = LANE * 4 + 0.7
const TAIL_MIN = 0.3
const RADIUS = [0.075, 0.062, 0.05, 0.04]
const GOLD = new THREE.Color('#ffd166')
const MAX_SPARKS = 700
const BG = '#0d0b14'

const laneX = (i: number) => (i - 1.5) * LANE

/** Three.js note highway: a 3D bass neck rolling toward you, with real strings and bloom. */
export default function Highway3D({ state, onFail }: { state: React.RefObject<HighwayState>; onFail: () => void }) {
  const host = useRef<HTMLDivElement>(null)
  const callout = useRef<HTMLDivElement>(null)
  const broke = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = host.current!
    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    } catch {
      onFail()
      return
    }
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75))
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    el.appendChild(renderer.domElement)
    renderer.domElement.className = 'highway'

    const scene = new THREE.Scene()
    scene.background = new THREE.Color(BG)
    scene.fog = new THREE.Fog(BG, 16, LEN + 6)
    const camera = new THREE.PerspectiveCamera(52, 1, 0.1, 120)
    camera.position.set(0, 3.3, 5.4)
    camera.lookAt(0, 0, -9)

    scene.add(new THREE.AmbientLight('#8877aa', 0.7))
    const sun = new THREE.DirectionalLight('#ffffff', 1.4)
    sun.position.set(2, 8, 6)
    scene.add(sun)
    const hitLight = new THREE.PointLight('#ffffff', 0, 6, 1.5)
    hitLight.position.set(0, 1, 0.5)
    scene.add(hitLight)

    const composer = new EffectComposer(renderer)
    composer.addPass(new RenderPass(scene, camera))
    const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.9, 0.55, 0.18)
    composer.addPass(bloom)
    composer.addPass(new OutputPass())

    // The neck: rosewood that scrolls with time, binding rails along both edges
    const wood = woodTexture()
    wood.wrapS = wood.wrapT = THREE.RepeatWrapping
    wood.repeat.set(1, 3)
    const neck = new THREE.Mesh(
      new THREE.PlaneGeometry(NECK_W, LEN + 8),
      new THREE.MeshStandardMaterial({ map: wood, roughness: 0.75, metalness: 0.05 }),
    )
    neck.rotation.x = -Math.PI / 2
    neck.position.z = -(LEN + 8) / 2 + 4
    scene.add(neck)
    const railMat = new THREE.MeshStandardMaterial({ color: '#d9d2c3', emissive: '#ffffff', emissiveIntensity: 0.05 })
    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.1, LEN + 8), railMat)
      rail.position.set((side * NECK_W) / 2, 0.05, -(LEN + 8) / 2 + 4)
      scene.add(rail)
    }

    // Fret wires roll toward you on every beat; bar lines are brighter and wear inlay dots.
    const fretGeo = new THREE.BoxGeometry(NECK_W, 0.05, 0.07)
    const fretMat = new THREE.MeshStandardMaterial({ color: '#b9b9c4', metalness: 0.9, roughness: 0.25 })
    const barMat = new THREE.MeshStandardMaterial({ color: '#ffffff', metalness: 0.9, roughness: 0.2, emissive: '#ffffff', emissiveIntensity: 0.35 })
    const inlayGeo = new THREE.CircleGeometry(0.13, 20)
    inlayGeo.rotateX(-Math.PI / 2)
    const inlayMat = new THREE.MeshStandardMaterial({ color: '#f2efe6', roughness: 0.3, emissive: '#ffffff', emissiveIntensity: 0.15 })
    const frets = Array.from({ length: 40 }, () => {
      const g = new THREE.Group()
      const wire = new THREE.Mesh(fretGeo, fretMat)
      wire.position.y = 0.025
      g.add(wire)
      for (const x of [-LANE, LANE]) {
        const dot = new THREE.Mesh(inlayGeo, inlayMat)
        dot.position.set(x, 0.005, 0.55)
        dot.name = 'inlay'
        g.add(dot)
      }
      g.visible = false
      scene.add(g)
      return { g, wire }
    })

    // Strings: cylinders with many segments so they can bend into a vibrating wave.
    const strings = STRINGS.map((str, i) => {
      const geo = new THREE.CylinderGeometry(RADIUS[i], RADIUS[i], LEN + 8, 8, 160, true)
      geo.rotateX(Math.PI / 2)
      const base = Float32Array.from(geo.attributes.position.array)
      const mat = new THREE.MeshStandardMaterial({ color: str.color, metalness: 0.85, roughness: 0.3, emissive: str.color, emissiveIntensity: 0.3 })
      const mesh = new THREE.Mesh(geo, mat)
      mesh.position.set(laneX(i), 0.22, -(LEN + 8) / 2 + 4)
      scene.add(mesh)
      return { geo, base, mat, mesh, color: new THREE.Color(str.color) }
    })
    const grey = new THREE.Color('#5a5a66')

    // Hit line and target rings
    const hitMat = new THREE.MeshStandardMaterial({ color: '#ffffff', emissive: '#ffffff', emissiveIntensity: 0.8 })
    const hitBar = new THREE.Mesh(new THREE.BoxGeometry(NECK_W, 0.04, 0.08), hitMat)
    hitBar.position.y = 0.04
    scene.add(hitBar)
    const rings = STRINGS.map((str, i) => {
      const mat = new THREE.MeshStandardMaterial({ color: str.color, emissive: str.color, emissiveIntensity: 0.6 })
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.045, 12, 40), mat)
      ring.rotation.x = -Math.PI / 2
      ring.position.set(laneX(i), 0.06, 0)
      scene.add(ring)
      return { ring, mat }
    })

    // Gems and tails, pooled by note index
    const gemGeo = new RoundedBoxGeometry(0.92, 0.3, 0.56, 3, 0.1)
    const gemMats = STRINGS.map((s) => new THREE.MeshStandardMaterial({ color: s.color, emissive: s.color, emissiveIntensity: 0.55, roughness: 0.25, metalness: 0.1 }))
    const missMat = new THREE.MeshStandardMaterial({ color: '#555555', roughness: 0.6 })
    // Fret numbers are upright badges that always face you, drawn after the glow so they stay sharp.
    const labelScene = new THREE.Scene()
    const labels = new Map<string, THREE.SpriteMaterial>()
    const labelMat = (text: string, sub: string, ring: string) => {
      const key = [text, sub, ring].join('|')
      let m = labels.get(key)
      if (!m) {
        m = new THREE.SpriteMaterial({ map: labelTexture(text, sub, ring), toneMapped: false, depthTest: false, depthWrite: false })
        labels.set(key, m)
      }
      return m
    }
    const gems = new Map<number, THREE.Group>()
    const freeGems: THREE.Group[] = []
    const tailGeo = new THREE.BoxGeometry(0.22, 0.06, 1)
    tailGeo.translate(0, 0, -0.5) // grows away from its start
    const tailMats = STRINGS.map((s) => new THREE.MeshStandardMaterial({ color: s.color, emissive: s.color, emissiveIntensity: 0.5, transparent: true, opacity: 0.55 }))
    const tails = new Map<number, THREE.Mesh>()
    const freeTails: THREE.Mesh[] = []

    // Stage-light beams (combo 25+)
    const beamGeo = new THREE.ConeGeometry(2.6, 22, 32, 1, true)
    beamGeo.translate(0, -11, 0) // tip at the origin
    const beams = STRINGS.map((s, i) => {
      const mat = new THREE.MeshBasicMaterial({ color: s.color, transparent: true, opacity: 0.1, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
      const beam = new THREE.Mesh(beamGeo, mat)
      beam.position.set((i - 1.5) * 6, 14, -LEN * 0.75)
      beam.visible = false
      scene.add(beam)
      return { beam, mat }
    })

    // Sparks and flames share one additive point cloud
    const pPos = new Float32Array(MAX_SPARKS * 3)
    const pCol = new Float32Array(MAX_SPARKS * 3)
    const pVel = new Float32Array(MAX_SPARKS * 3)
    const pBase = new Float32Array(MAX_SPARKS * 3)
    const pLife = new Float32Array(MAX_SPARKS)
    const pMax = new Float32Array(MAX_SPARKS).fill(1)
    const pGrav = new Float32Array(MAX_SPARKS)
    let pNext = 0
    const pGeo = new THREE.BufferGeometry()
    pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3))
    pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3))
    const points = new THREE.Points(pGeo, new THREE.PointsMaterial({ size: 0.11, vertexColors: true, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false }))
    points.frustumCulled = false
    scene.add(points)
    const spawn = (x: number, y: number, z: number, vx: number, vy: number, vz: number, c: THREE.Color, life: number, grav: number) => {
      const k = pNext
      pNext = (pNext + 1) % MAX_SPARKS
      pPos.set([x, y, z], k * 3)
      pVel.set([vx, vy, vz], k * 3)
      pBase.set([c.r, c.g, c.b], k * 3)
      pLife[k] = pMax[k] = life
      pGrav[k] = grav
    }
    const white = new THREE.Color('#ffffff')
    const burst = (lane: number, count: number, power: number) => {
      const c = new THREE.Color(STRINGS[lane].color)
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2
        const up = 0.5 + Math.random()
        spawn(laneX(lane), 0.25, 0, Math.cos(a) * power * Math.random(), up * power, Math.sin(a) * power * Math.random() * 0.6,
          Math.random() < 0.3 ? white : c, 0.4 + Math.random() * 0.5, -9)
      }
    }

    // Faraway stars for depth
    const starPos = new Float32Array(600 * 3)
    for (let i = 0; i < 600; i++) starPos.set([(Math.random() - 0.5) * 120, 4 + Math.random() * 40, -40 - Math.random() * 50], i * 3)
    const starGeo = new THREE.BufferGeometry()
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3))
    scene.add(new THREE.Points(starGeo, new THREE.PointsMaterial({ size: 0.25, color: '#8a7fb8', fog: false })))

    const resize = () => {
      const w = el.clientWidth
      const h = el.clientHeight
      if (!w || !h) return
      renderer.setSize(w, h, false)
      composer.setSize(w, h)
      camera.aspect = w / h
      // Keep the whole neck in view on narrow (portrait) screens.
      camera.fov = w / h < 1 ? 70 : 52
      camera.updateProjectionMatrix()
    }
    const ro = new ResizeObserver(resize)
    ro.observe(el)
    resize()

    const fx = new HighwayFx()
    let raf = 0
    let last = performance.now()
    let shownTier = -1
    const draw = () => {
      raf = requestAnimationFrame(draw)
      const s = state.current
      if (!s) return
      const wall = performance.now()
      const dt = Math.min(0.05, (wall - last) / 1000)
      last = wall
      const anim = wall / 1000
      const now = s.now()
      const zOf = (t: number) => -((t - now) / LOOKAHEAD) * LEN

      for (const e of fx.sync(s.notes, s.grades, anim)) {
        if (e.kind !== 'hit') continue
        const perfect = e.grade === 'perfect'
        if (!calm) burst(e.note.string, perfect ? 45 : 22, perfect ? 3.4 : 2.4)
        hitLight.color.set(STRINGS[e.note.string].color)
        hitLight.position.x = laneX(e.note.string)
        hitLight.intensity = perfect ? 14 : 8
      }
      fx.step(dt, 0)
      hitLight.intensity *= Math.exp(-dt * 8)
      const tier = fx.tier
      const gold = tier >= 2

      let pulse = 0
      for (let i = 0; i < s.beatTimes.length; i += s.beatsPerBar) {
        const age = now - s.beatTimes[i]
        if (age >= 0 && age < 0.6) pulse = Math.max(pulse, Math.exp(-age * 6))
      }
      bloom.strength = 0.85 + pulse * 0.35 + (tier >= 0 ? 0.15 : 0)
      hitMat.emissive.copy(gold ? GOLD : white)
      hitMat.emissiveIntensity = 0.7 + pulse * 1.3
      railMat.emissive.set(gold ? '#ffd166' : tier >= 0 ? '#ff7a2f' : '#ffffff')
      railMat.emissiveIntensity = tier >= 0 ? 0.6 + 0.25 * Math.sin(anim * 9) : 0.05

      // Wood scrolls with the music
      wood.offset.y = ((now / LOOKAHEAD) * LEN) / ((LEN + 8) / 3)

      // Fret wires on beats
      let f = 0
      for (let i = 0; i < s.beatTimes.length && f < frets.length; i++) {
        const z = zOf(s.beatTimes[i])
        if (z > 3 || z < -LEN - 2) continue
        const { g, wire } = frets[f++]
        const bar = i % s.beatsPerBar === 0
        g.visible = true
        g.position.z = z
        wire.material = bar ? barMat : fretMat
        for (const c of g.children) if (c.name === 'inlay') c.visible = bar
      }
      for (; f < frets.length; f++) frets[f].g.visible = false

      // Vibrating strings
      strings.forEach((st, i) => {
        const pos = st.geo.attributes.position as THREE.BufferAttribute
        const amp = calm ? 0 : fx.wobble[i] * 0.16
        const arr = pos.array as Float32Array
        for (let v = 0; v < arr.length; v += 3) {
          const worldZ = st.base[v + 2] + st.mesh.position.z
          const depth = Math.max(0, -worldZ / LEN)
          const off = amp * Math.exp(-depth * 3.5) * Math.sin(worldZ * 2.2 + anim * 70)
          arr[v] = st.base[v] + off
          arr[v + 1] = st.base[v + 1] + off * 0.4
        }
        pos.needsUpdate = true
        st.mat.color.copy(st.color).lerp(grey, fx.dull[i])
        st.mat.emissive.copy(st.color).lerp(grey, fx.dull[i])
        st.mat.emissiveIntensity = 0.25 + fx.wobble[i] * 1.6
      })

      // Target rings brighten as a note approaches their string
      const soon = [0, 0, 0, 0]
      for (const n of s.notes) {
        if (s.grades[n.idx] !== null) continue
        const until = n.time - now
        if (until > 0.5) break
        if (until > -0.15) soon[n.string] = Math.max(soon[n.string], 1 - Math.max(0, until) / 0.5)
      }
      rings.forEach(({ ring, mat }, i) => {
        mat.emissive.set(gold ? '#ffd166' : STRINGS[i].color)
        mat.emissiveIntensity = 0.5 + soon[i] * 2 + fx.flash[i] * 3
        ring.scale.setScalar(1 + soon[i] * 0.15 + fx.flash[i] * 0.3)
      })

      // Gems and tails
      const seenGems = new Set<number>()
      const seenTails = new Set<number>()
      for (const n of s.notes) {
        const z = zOf(n.time)
        if (z < -LEN - 1) break
        const grade = s.grades[n.idx]
        const held = grade === 'perfect' || grade === 'good'
        const end = n.end ?? n.time
        if (end - n.time >= TAIL_MIN) {
          const zEnd = Math.max(zOf(end), -LEN - 1)
          const zStart = held ? Math.min(z, 0) : Math.min(z, 3)
          if (zStart > zEnd && zOf(end) < 2.5) {
            let tail = tails.get(n.idx)
            if (!tail) {
              tail = freeTails.pop() ?? new THREE.Mesh(tailGeo)
              scene.add(tail)
              tails.set(n.idx, tail)
            }
            tail.material = grade === 'miss' ? missMat : tailMats[n.string]
            tail.position.set(laneX(n.string), 0.12, zStart)
            tail.scale.set(held && !calm ? 1 + 0.25 * Math.sin(anim * 40) : 1, 1, zStart - zEnd)
            seenTails.add(n.idx)
            if (held && z >= 0) {
              fx.wobble[n.string] = Math.max(fx.wobble[n.string], 0.45)
              if (!calm && Math.random() < 0.6) burst(n.string, 1, 1.6)
            }
          }
        }
        if (held || z > 2.5) continue
        let gem = gems.get(n.idx)
        if (!gem) {
          gem = freeGems.pop() ?? makeGem(gemGeo)
          scene.add(gem)
          labelScene.add(gem.userData.label)
          gems.set(n.idx, gem)
        }
        const label = gem.userData.label as THREE.Sprite
        label.material = labelMat(String(n.fret), s.showNames ? midiToName(n.midi, false) : '', grade === 'miss' ? '#555555' : STRINGS[n.string].color)
        // Far badges grow a little so they stay readable before the note arrives.
        label.scale.setScalar(0.62 * (1 + Math.max(0, -z / LEN) * 0.9))
        label.position.set(laneX(n.string), 0.72, z)
        ;(gem.children[0] as THREE.Mesh).material = grade === 'miss' ? missMat : gemMats[n.string]
        gem.position.set(laneX(n.string), 0.3, z)
        seenGems.add(n.idx)
      }
      for (const [idx, gem] of gems) if (!seenGems.has(idx)) {
        scene.remove(gem)
        labelScene.remove(gem.userData.label)
        gems.delete(idx)
        freeGems.push(gem)
      }
      for (const [idx, tail] of tails) if (!seenTails.has(idx)) {
        scene.remove(tail)
        tails.delete(idx)
        freeTails.push(tail)
      }

      // Flames rising off the rails (combo 10+)
      if (tier >= 0 && !calm) {
        const flame = new THREE.Color(gold ? '#ffd166' : '#ff7a2f')
        for (let k = 0; k < 6; k++) {
          const side = Math.random() < 0.5 ? -1 : 1
          spawn((side * NECK_W) / 2, 0.1, -Math.random() * LEN * 0.8, side * 0.2, 1.2 + Math.random() * 1.5, 0, flame, 0.5 + Math.random() * 0.4, 0.8)
        }
      }

      // Stage lights (combo 25+)
      beams.forEach(({ beam, mat }, i) => {
        beam.visible = tier >= 1
        if (!beam.visible) return
        mat.color.set(gold ? '#ffd166' : STRINGS[i].color)
        beam.rotation.z = calm ? 0 : Math.sin(anim * 0.7 + i * 1.7) * 0.4
        beam.rotation.x = 0.5
        mat.opacity = 0.07 + pulse * 0.06
      })

      // Particles
      for (let k = 0; k < MAX_SPARKS; k++) {
        if (pLife[k] <= 0) {
          pCol[k * 3] = pCol[k * 3 + 1] = pCol[k * 3 + 2] = 0
          continue
        }
        pLife[k] -= dt
        pVel[k * 3 + 1] += pGrav[k] * dt
        pPos[k * 3] += pVel[k * 3] * dt
        pPos[k * 3 + 1] += pVel[k * 3 + 1] * dt
        pPos[k * 3 + 2] += pVel[k * 3 + 2] * dt
        const a = Math.max(0, pLife[k] / pMax[k])
        pCol[k * 3] = pBase[k * 3] * a
        pCol[k * 3 + 1] = pBase[k * 3 + 1] * a
        pCol[k * 3 + 2] = pBase[k * 3 + 2] * a
      }
      pGeo.attributes.position.needsUpdate = true
      pGeo.attributes.color.needsUpdate = true

      // Overlays: tier call-out and combo-break glow
      if (tier !== shownTier) {
        shownTier = tier
        if (tier >= 0 && callout.current) {
          callout.current.textContent = TIERS[tier].name
          callout.current.classList.remove('show')
          void callout.current.offsetWidth // restart the animation
          callout.current.classList.add('show')
          callout.current.classList.toggle('gold', gold)
        }
      }
      if (broke.current) broke.current.style.opacity = String(fx.broke)

      composer.render()
      renderer.autoClear = false
      renderer.clearDepth()
      renderer.render(labelScene, camera)
      renderer.autoClear = true
    }
    raf = requestAnimationFrame(draw)

    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      scene.traverse((o) => {
        const m = o as THREE.Mesh
        m.geometry?.dispose()
        const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : []
        mats.forEach((x) => x.dispose())
      })
      ;[gemGeo, tailGeo, ...gemMats, ...tailMats, missMat].forEach((x) => x.dispose())
      labels.forEach((m) => {
        m.map?.dispose()
        m.dispose()
      })
      wood.dispose()
      composer.dispose()
      renderer.dispose()
      renderer.domElement.remove()
    }
  }, [state, onFail])

  return (
    <div ref={host} className="highway3d">
      <div ref={broke} className="hw3d-broke" />
      <div ref={callout} className="hw3d-callout" />
    </div>
  )
}

function makeGem(gemGeo: THREE.BufferGeometry): THREE.Group {
  const g = new THREE.Group()
  g.add(new THREE.Mesh(gemGeo))
  g.userData.label = new THREE.Sprite()
  return g
}

/** Dark rosewood with streaky grain, drawn once on a canvas. */
function woodTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = 256
  c.height = 512
  const g = c.getContext('2d')!
  g.fillStyle = '#2a1a14'
  g.fillRect(0, 0, c.width, c.height)
  for (let i = 0; i < 140; i++) {
    const x = Math.random() * c.width
    g.strokeStyle = `rgba(${Math.random() < 0.5 ? '15,8,6' : '70,44,30'},${0.25 + Math.random() * 0.35})`
    g.lineWidth = 0.5 + Math.random() * 2.5
    g.beginPath()
    g.moveTo(x, 0)
    for (let y = 0; y <= c.height; y += 32) g.lineTo(x + Math.sin(y * 0.02 + i) * 4, y)
    g.stroke()
  }
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

/** A fret-number badge: big black number on a white disc ringed in the string's colour. */
function labelTexture(text: string, sub: string, ring: string): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = c.height = 128
  const g = c.getContext('2d')!
  g.beginPath()
  g.arc(64, 64, 56, 0, Math.PI * 2)
  g.fillStyle = '#ffffff'
  g.fill()
  g.lineWidth = 10
  g.strokeStyle = ring
  g.stroke()
  g.fillStyle = '#0d0b14'
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.font = `900 ${text.length > 1 ? 58 : 70}px system-ui`
  g.fillText(text, 64, sub ? 54 : 68)
  if (sub) {
    g.font = '800 26px system-ui'
    g.fillText(sub, 64, 94)
  }
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}
