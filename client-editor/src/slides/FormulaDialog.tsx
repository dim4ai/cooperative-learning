// «∑ Формула»: typing a formula (MathLive: `/` — fraction, `sqrt` — root, like in Word) or its LaTeX;
// the preview is the very picture that goes on the slide. Loaded lazily (MathLive + MathJax are big).
import { useEffect, useRef, useState } from 'react'
import { MathfieldElement } from 'mathlive'
import { renderFormula, setFontLoader, type FormulaSpec, type RenderedFormula } from './formula'

// rarer glyphs of the formula font (Cyrillic, arrows…) — separate chunks, fetched when needed
const fontFiles = import.meta.glob('../../node_modules/@mathjax/mathjax-newcm-font/mjs/svg/dynamic/*.js')
setFontLoader(name => {
  const file = Object.keys(fontFiles).find(k => k.endsWith('/' + name.split('/').pop()))
  return file ? fontFiles[file]() : Promise.reject(new Error(`no font file for ${name}`))
})

MathfieldElement.fontsDirectory = '/mathlive-fonts' // copied from node_modules by predev/prebuild
MathfieldElement.soundsDirectory = null

const GEOMETRY = {
  perp: '\\perp', parallel: '\\parallel', angle: '\\angle', triangle: '\\triangle',
  cong: '\\cong', sim: '\\sim', grad: '^{\\circ}',
}

const MESSAGES: [RegExp, string][] = [
  [/^Missing close brace/, 'Не хватает закрывающей скобки }'],
  [/^Extra close brace/, 'Лишняя скобка }'],
  [/^Undefined control sequence (.*)/, 'Неизвестная команда $1'],
  [/^Missing argument for (.*)/, 'Не хватает аргумента у $1'],
  [/^Double exponent/, 'Две степени подряд: поставьте скобки { }'],
  [/^Double subscripts/, 'Два индекса подряд: поставьте скобки { }'],
]
const ru = (m: string) => { for (const [re, t] of MESSAGES) if (re.test(m)) return m.replace(re, t); return m }

interface Props {
  initial: FormulaSpec
  editing: boolean
  onDone: (spec: FormulaSpec, rendered: RenderedFormula) => void
  onClose: () => void
}

export default function FormulaDialog({ initial, editing, onDone, onClose }: Props) {
  const [tex, setTex] = useState(initial.tex)
  const [color, setColor] = useState(initial.color)
  const [result, setResult] = useState<{ ok: RenderedFormula; url: string } | { error: string } | null>(null)
  const host = useRef<HTMLDivElement>(null)
  const mf = useRef<MathfieldElement | null>(null)

  // the visual field: a web component, created by hand (no JSX typings needed)
  useEffect(() => {
    const el = new MathfieldElement()
    el.value = initial.tex
    el.smartFence = true
    el.style.cssText = 'display:block;width:100%;font-size:30px;padding:8px;border:1px solid #d1d5db;border-radius:6px;min-height:64px'
    el.addEventListener('input', () => setTex(el.value))
    host.current!.appendChild(el)
    // school geometry by words (MathLive's own set has alpha, pi, sqrt… but not these); only once mounted
    el.inlineShortcuts = { ...el.inlineShortcuts, ...GEOMETRY }
    mf.current = el
    requestAnimationFrame(() => el.focus())
    return () => { el.remove(); mf.current = null }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // LaTeX typed in the text field → the visual one
  function typeTex(v: string) {
    setTex(v)
    if (mf.current && mf.current.value !== v) mf.current.setValue(v, { silenceNotifications: true })
  }

  // the preview is what goes on the slide
  useEffect(() => {
    let alive = true
    const t = setTimeout(() => {
      if (!tex.trim()) { setResult(null); return }
      renderFormula({ tex, color }).then(
        ok => { if (alive) setResult({ ok, url: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(ok.svg) }) },
        e => { if (alive) setResult({ error: ru((e as Error).message) }) },
      )
    }, 150)
    return () => { alive = false; clearTimeout(t) }
  }, [tex, color])

  const ok = result && 'ok' in result ? result.ok : null
  // render again: the preview may be a keystroke behind
  const done = () => { if (ok) renderFormula({ tex, color }).then(r => onDone({ tex, color }, r), e => setResult({ error: ru((e as Error).message) })) }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose() }
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); doneRef.current() }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [onClose])
  const doneRef = useRef(done)
  doneRef.current = done

  return (
    <div role="dialog" aria-modal="true" aria-label="Формула" data-testid="formula-dialog"
      onKeyDown={e => e.stopPropagation()}
      onPointerDown={e => { if (e.target === e.currentTarget) onClose() }}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 16 }}>
      <div style={{ background: '#fff', borderRadius: 8, width: 720, maxWidth: '100%', boxShadow: '0 8px 32px rgba(0,0,0,.3)', color: '#1f2937' }}>
        <div style={{ padding: '14px 18px', borderBottom: '1px solid #e5e7eb', fontWeight: 600 }}>{editing ? 'Изменить формулу' : 'Формула'}</div>
        <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div ref={host} data-testid="formula-field" />
          <div style={{ fontSize: 12, color: '#6b7280' }}>
            <b>/</b> — дробь, <b>sqrt</b> — корень, <b>^</b> — степень, <b>_</b> — индекс, стрелка → — выйти из дроби или степени.
            Словами: <b>perp</b> ⊥, <b>parallel</b> ∥, <b>angle</b> ∠, <b>triangle</b> △, <b>grad</b> °, <b>alpha</b> α, <b>pi</b> π, <b>&lt;=</b> ≤, <b>!=</b> ≠. Любая команда LaTeX — через <b>\</b>, например <b>\cdot</b> и пробел.
          </div>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: '#6b7280' }}>
            LaTeX
            <input value={tex} onChange={e => typeTex(e.target.value)} spellCheck={false} data-testid="formula-tex"
              style={{ fontFamily: 'ui-monospace, monospace', fontSize: 14, padding: '6px 8px', border: '1px solid #d1d5db', borderRadius: 5, color: '#1f2937' }} />
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            <span>Цвет</span>
            <input type="color" value={color} onChange={e => setColor(e.target.value)} title="Цвет формулы" />
            <span style={{ flex: 1 }} />
            <span style={{ fontSize: 12, color: '#6b7280' }}>Так формула будет выглядеть на слайде</span>
          </div>
          <div data-testid="formula-preview" style={{
            minHeight: 110, maxHeight: 260, overflow: 'auto', border: '1px dashed #d1d5db', borderRadius: 6, padding: 12,
            display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#fafafa',
          }}>
            {result && 'error' in result && <span role="alert" style={{ color: '#b91c1c', fontSize: 13 }}>{result.error}</span>}
            {result && 'ok' in result && <img src={result.url} alt={tex} style={{ maxWidth: '100%' }} />}
            {!result && <span style={{ color: '#9ca3af', fontSize: 13 }}>Наберите формулу</span>}
          </div>
        </div>
        <div style={{ padding: '12px 18px', borderTop: '1px solid #e5e7eb', display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" onClick={onClose} style={{ padding: '6px 14px', borderRadius: 5, border: '1px solid #d1d5db', background: '#fff' }}>Отмена</button>
          <button type="button" onClick={done} disabled={!ok} data-testid="formula-done" title="Ctrl+Enter"
            style={{ padding: '6px 14px', borderRadius: 5, border: 'none', background: '#4a90e2', color: '#fff', opacity: ok ? 1 : 0.5 }}>
            {editing ? 'Сохранить' : 'Вставить'}
          </button>
        </div>
      </div>
    </div>
  )
}
