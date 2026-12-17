import { cleanPractice, MAX_CHUNK_BARS, type Practice } from './stepper'

const QUICK_BARS = [2, 4, 8]
const ACCURACIES = [0.7, 0.8, 0.9, 0.95, 1]

/** Chunk size, clear rule, start bar and auto-advance for step-through practice. */
export function PracticeControls({ value, totalBars, onChange }: { value: Practice; totalBars: number; onChange: (p: Practice) => void }) {
  const set = (patch: Partial<Practice>) => onChange(cleanPractice({ ...value, ...patch }, totalBars))
  return (
    <div className="arena-practice">
      <div className="row">
        <span className="muted small">Chunks of</span>
        <div className="seg">
          {QUICK_BARS.map((b) => (
            <button key={b} className={b === value.bars ? 'on' : ''} onClick={() => set({ bars: b })}>
              {b}
            </button>
          ))}
        </div>
        <input type="number" min={1} max={MAX_CHUNK_BARS} value={value.bars} onChange={(ev) => set({ bars: Number(ev.target.value) })} aria-label="Bars per chunk" />
        <span className="muted small">bars, from bar</span>
        <input type="number" min={1} max={totalBars} value={value.startBar} onChange={(ev) => set({ startBar: Number(ev.target.value) })} aria-label="Start bar" />
      </div>
      <div className="row">
        <span className="muted small">Move on after</span>
        <input type="number" min={1} max={10} value={value.passes} onChange={(ev) => set({ passes: Number(ev.target.value) })} aria-label="Clean passes needed" />
        <span className="muted small">clean pass{value.passes > 1 ? 'es' : ''} at</span>
        <select value={value.minAccuracy} onChange={(ev) => set({ minAccuracy: Number(ev.target.value) })} aria-label="Accuracy needed">
          {ACCURACIES.map((a) => (
            <option key={a} value={a}>
              {Math.round(a * 100)}%{a === 1 ? ' (perfect)' : ''}
            </option>
          ))}
          {!ACCURACIES.includes(value.minAccuracy) && <option value={value.minAccuracy}>{Math.round(value.minAccuracy * 100)}%</option>}
        </select>
        <label className="check">
          <input type="checkbox" checked={value.autoAdvance} onChange={(ev) => set({ autoAdvance: ev.target.checked })} /> go to the next chunk by itself
        </label>
      </div>
    </div>
  )
}
