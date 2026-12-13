// A drum kit synthesized once per AudioContext and rendered to buffers (drum-machine style),
// then played back as samples. Rendering offline lets each hit use a richer chain than we could
// afford live: layered transients, saturation, a compressor and a small room, baked in.
//
// Bass-detector safety (it matters when a mic hears the speakers): the kick's thump is short and
// high-passed, and the snare's body is mostly band-passed noise with only a very short tonal tick,
// so neither holds a steady pitch long enough to read as a bass note.

export type KitSound = 'kick' | 'snare' | 'hat' | 'openHat' | 'stick' | 'block' | 'blockHi'

export type Kit = Record<KitSound, AudioBuffer>

const kits = new WeakMap<BaseAudioContext, Kit>()
const loading = new WeakMap<BaseAudioContext, Promise<Kit>>()

/** The kit for this context if it has finished rendering, else null (and starts rendering it). */
export function kitFor(ctx: BaseAudioContext): Kit | null {
  const kit = kits.get(ctx)
  if (kit) return kit
  if (typeof OfflineAudioContext !== 'undefined') loadKit(ctx).catch(() => {})
  return null
}

/** Renders the kit (once per context). Safe to call repeatedly. */
export function loadKit(ctx: BaseAudioContext): Promise<Kit> {
  const done = kits.get(ctx)
  if (done) return Promise.resolve(done)
  let p = loading.get(ctx)
  if (!p) {
    p = renderKit(ctx.sampleRate).then(
      (kit) => {
        kits.set(ctx, kit)
        return kit
      },
      (err: unknown) => {
        // Let a later call try again; until then the old synth drums play.
        loading.delete(ctx)
        throw err
      },
    )
    loading.set(ctx, p)
  }
  return p
}

/**
 * Plays one hit. `vel` 0..1. A tiny random pitch/level drift keeps repeated hits from sounding
 * like a machine gun. Returns the source so callers can cancel it.
 */
export function playKit(
  ctx: BaseAudioContext,
  kit: Kit,
  sound: KitSound,
  time: number,
  dest: AudioNode,
  vel = 1,
): AudioBufferSourceNode {
  const src = ctx.createBufferSource()
  src.buffer = kit[sound]
  const drift = sound === 'block' || sound === 'blockHi' ? 0 : (Math.random() - 0.5) * 0.03
  src.playbackRate.value = 1 + drift
  const g = ctx.createGain()
  // Velocity shapes level on a curve (soft hits drop faster than linear, like real drums).
  g.gain.value = Math.max(0.0001, vel) ** 1.4 * (0.94 + Math.random() * 0.06)
  src.connect(g).connect(dest)
  src.start(Math.max(time, ctx.currentTime))
  return src
}

// ---------------------------------------------------------------- rendering

const LEN: Record<KitSound, number> = {
  kick: 0.7,
  snare: 0.7,
  hat: 0.35,
  openHat: 0.9,
  stick: 0.3,
  block: 0.25,
  blockHi: 0.25,
}

const LEVEL: Record<KitSound, number> = {
  kick: 0.95,
  snare: 0.7,
  hat: 0.28,
  openHat: 0.24,
  stick: 0.45,
  block: 0.5,
  blockHi: 0.6,
}

/** How much of the room each sound gets. */
const ROOM: Record<KitSound, number> = {
  kick: 0.08,
  snare: 0.22,
  hat: 0.1,
  openHat: 0.12,
  stick: 0.15,
  block: 0.1,
  blockHi: 0.1,
}

async function renderKit(rate: number): Promise<Kit> {
  const room = await renderRoom(rate)
  const entries = await Promise.all(
    (Object.keys(LEN) as KitSound[]).map(async (s) => [s, await renderSound(s, rate, room)] as const),
  )
  return Object.fromEntries(entries) as Kit
}

async function renderSound(sound: KitSound, rate: number, room: AudioBuffer): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(2, Math.ceil(LEN[sound] * rate), rate)
  // dry + room → glue compressor → gentle tape-ish saturation → out
  const comp = ctx.createDynamicsCompressor()
  comp.threshold.value = -16
  comp.knee.value = 8
  comp.ratio.value = 3.5
  comp.attack.value = 0.004
  comp.release.value = 0.12
  const sat = ctx.createWaveShaper()
  sat.curve = softClip(1.6)
  sat.oversample = '2x'
  const out = ctx.createGain()
  out.gain.value = LEVEL[sound]
  comp.connect(sat).connect(out).connect(ctx.destination)

  const dry = ctx.createGain()
  dry.connect(comp)
  const verb = ctx.createConvolver()
  verb.buffer = room
  const wet = ctx.createGain()
  wet.gain.value = ROOM[sound]
  dry.connect(verb).connect(wet).connect(comp)

  VOICES[sound](ctx, dry)
  return ctx.startRendering()
}

type Voice = (ctx: OfflineAudioContext, out: AudioNode) => void

const VOICES: Record<KitSound, Voice> = {
  kick(ctx, out) {
    // Body: sine with a fast pitch drop (the "thump"), slightly driven.
    const body = ctx.createOscillator()
    body.frequency.setValueAtTime(150, 0)
    body.frequency.exponentialRampToValueAtTime(58, 0.045)
    body.frequency.exponentialRampToValueAtTime(46, 0.3)
    const drive = ctx.createWaveShaper()
    drive.curve = softClip(2.5)
    const bodyEnv = envelope(ctx, 1, 0.001, 0.36)
    body.connect(drive).connect(bodyEnv)
    // Keep sub rumble below the bass's lowest note out of the mix.
    const hp = ctx.createBiquadFilter()
    hp.type = 'highpass'
    hp.frequency.value = 38
    bodyEnv.connect(hp).connect(out)
    body.start(0)
    body.stop(0.45)
    // Beater click: a few ms of band-passed noise.
    hit(ctx, out, { type: 'bandpass', freq: 3200, q: 0.9, peak: 0.35, decay: 0.012 })
    // Low "knock" so the kick speaks on small speakers.
    tone(ctx, out, { freq: 220, to: 120, glide: 0.02, peak: 0.25, decay: 0.03, type: 'triangle' })
  },

  snare(ctx, out) {
    // Shell: very short tonal tick (too short to read as a bass note).
    tone(ctx, out, { freq: 330, to: 240, glide: 0.02, peak: 0.45, decay: 0.035, type: 'triangle' })
    tone(ctx, out, { freq: 190, to: 170, glide: 0.02, peak: 0.25, decay: 0.03, type: 'sine' })
    // Body: band-passed noise.
    hit(ctx, out, { type: 'bandpass', freq: 240, q: 1.2, peak: 0.55, decay: 0.08 })
    // Wires: bright noise with a longer tail — the "rattle".
    hit(ctx, out, { type: 'highpass', freq: 1800, peak: 0.6, decay: 0.2, shelf: 5500 })
    // Crack.
    hit(ctx, out, { type: 'bandpass', freq: 4500, q: 1.4, peak: 0.4, decay: 0.01 })
  },

  hat(ctx, out) {
    metal(ctx, out, 0.055, 0.9)
  },

  openHat(ctx, out) {
    metal(ctx, out, 0.42, 0.75)
  },

  stick(ctx, out) {
    // Drumstick click for count-ins: woody, short.
    tone(ctx, out, { freq: 1900, to: 1500, glide: 0.01, peak: 0.5, decay: 0.018, type: 'sine' })
    hit(ctx, out, { type: 'bandpass', freq: 2600, q: 3, peak: 0.6, decay: 0.02 })
  },

  block(ctx, out) {
    woodblock(ctx, out, 820)
  },

  blockHi(ctx, out) {
    woodblock(ctx, out, 1180)
  },
}

/** Classic analog-drum-machine hi-hat: six detuned square waves, band-passed. */
function metal(ctx: OfflineAudioContext, out: AudioNode, decay: number, peak: number) {
  const ratios = [2, 3, 4.16, 5.43, 6.79, 8.21]
  const base = 40
  const bp = ctx.createBiquadFilter()
  bp.type = 'bandpass'
  bp.frequency.value = 10000
  bp.Q.value = 0.8
  const hp = ctx.createBiquadFilter()
  hp.type = 'highpass'
  hp.frequency.value = 7000
  const env = envelope(ctx, peak, 0.0008, decay)
  bp.connect(hp).connect(env).connect(out)
  for (const r of ratios) {
    const o = ctx.createOscillator()
    o.type = 'square'
    o.frequency.value = base * r
    const g = ctx.createGain()
    g.gain.value = 0.18
    o.connect(g).connect(bp)
    o.start(0)
    o.stop(decay + 0.05)
  }
  // A breath of noise for sizzle.
  hit(ctx, out, { type: 'highpass', freq: 8000, peak: peak * 0.35, decay: decay * 0.8 })
}

/** Woodblock: two inharmonic resonances plus a noise tap. */
function woodblock(ctx: OfflineAudioContext, out: AudioNode, f: number) {
  tone(ctx, out, { freq: f * 1.04, to: f, glide: 0.008, peak: 0.7, decay: 0.05, type: 'sine' })
  tone(ctx, out, { freq: f * 2.76, to: f * 2.7, glide: 0.008, peak: 0.22, decay: 0.025, type: 'sine' })
  hit(ctx, out, { type: 'bandpass', freq: f * 3, q: 2, peak: 0.3, decay: 0.006 })
}

function envelope(ctx: BaseAudioContext, peak: number, attack: number, decay: number): GainNode {
  const g = ctx.createGain()
  g.gain.setValueAtTime(0.0001, 0)
  g.gain.exponentialRampToValueAtTime(peak, attack)
  g.gain.exponentialRampToValueAtTime(0.0001, attack + decay)
  return g
}

function tone(
  ctx: OfflineAudioContext,
  out: AudioNode,
  o: { freq: number; to: number; glide: number; peak: number; decay: number; type: OscillatorType },
) {
  const osc = ctx.createOscillator()
  osc.type = o.type
  osc.frequency.setValueAtTime(o.freq, 0)
  osc.frequency.exponentialRampToValueAtTime(o.to, o.glide)
  osc.connect(envelope(ctx, o.peak, 0.0008, o.decay)).connect(out)
  osc.start(0)
  osc.stop(o.decay + 0.05)
}

function hit(
  ctx: OfflineAudioContext,
  out: AudioNode,
  o: { type: BiquadFilterType; freq: number; q?: number; peak: number; decay: number; shelf?: number },
) {
  const src = ctx.createBufferSource()
  src.buffer = noiseBuffer(ctx, o.decay + 0.06)
  const f = ctx.createBiquadFilter()
  f.type = o.type
  f.frequency.value = o.freq
  if (o.q !== undefined) f.Q.value = o.q
  let node: AudioNode = src.connect(f)
  if (o.shelf) {
    const s = ctx.createBiquadFilter()
    s.type = 'highshelf'
    s.frequency.value = o.shelf
    s.gain.value = 4
    node = node.connect(s)
  }
  node.connect(envelope(ctx, o.peak, 0.0006, o.decay)).connect(out)
  src.start(0)
}

function noiseBuffer(ctx: BaseAudioContext, sec: number): AudioBuffer {
  const buf = ctx.createBuffer(1, Math.ceil(sec * ctx.sampleRate), ctx.sampleRate)
  const d = buf.getChannelData(0)
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1
  return buf
}

/** Small, dark room: stereo noise with an exponential tail, low-passed. */
async function renderRoom(rate: number): Promise<AudioBuffer> {
  const sec = 0.55
  const ctx = new OfflineAudioContext(2, Math.ceil(sec * rate), rate)
  const buf = ctx.createBuffer(2, Math.ceil(sec * rate), rate)
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch)
    for (let i = 0; i < d.length; i++) {
      const t = i / rate
      // Early reflections are denser at the start; the tail decays ~ -60 dB over the length.
      d[i] = (Math.random() * 2 - 1) * Math.exp(-t * 12.5) * (t < 0.004 ? t / 0.004 : 1)
    }
  }
  const src = ctx.createBufferSource()
  src.buffer = buf
  const lp = ctx.createBiquadFilter()
  lp.type = 'lowpass'
  lp.frequency.value = 5200
  src.connect(lp).connect(ctx.destination)
  src.start(0)
  return ctx.startRendering()
}

function softClip(amount: number): Float32Array<ArrayBuffer> {
  const n = 1024
  const curve = new Float32Array(n)
  const norm = Math.tanh(amount)
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1
    curve[i] = Math.tanh(x * amount) / norm
  }
  return curve
}
