/**
 * A plain electric-bass-ish pluck, for hearing a tab before you play it (Audition).
 * Sine fundamental plus a filtered sawtooth for the growl, a fast pluck envelope, and the filter
 * closing as the note rings, the way a plucked string loses its brightness.
 */
export function pluckBass(ctx: BaseAudioContext, midi: number, time: number, dur: number, dest: AudioNode, vel = 1) {
  const f = 440 * 2 ** ((midi - 69) / 12)
  const len = Math.max(0.12, Math.min(dur, 2.5))
  const out = ctx.createGain()
  out.gain.setValueAtTime(0.0001, time)
  out.gain.exponentialRampToValueAtTime(0.5 * vel, time + 0.006)
  out.gain.exponentialRampToValueAtTime(0.28 * vel, time + 0.12)
  out.gain.setValueAtTime(0.28 * vel, time + len * 0.85)
  out.gain.exponentialRampToValueAtTime(0.0001, time + len + 0.06)
  out.connect(dest)

  const lp = ctx.createBiquadFilter()
  lp.type = 'lowpass'
  lp.Q.value = 2
  lp.frequency.setValueAtTime(Math.min(4000, f * 14), time)
  lp.frequency.exponentialRampToValueAtTime(Math.max(f * 2.5, 180), time + 0.35)
  lp.connect(out)

  const saw = ctx.createOscillator()
  saw.type = 'sawtooth'
  saw.frequency.value = f
  const sawGain = ctx.createGain()
  sawGain.gain.value = 0.35
  saw.connect(sawGain).connect(lp)

  const sine = ctx.createOscillator()
  sine.type = 'sine'
  sine.frequency.value = f
  sine.connect(out)

  const stop = time + len + 0.1
  for (const o of [saw, sine]) {
    o.start(time)
    o.stop(stop)
  }
  return sine
}
