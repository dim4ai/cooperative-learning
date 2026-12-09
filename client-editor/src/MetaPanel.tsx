import { useEffect, useRef, useState } from 'react'
import type { LessonMeta } from './types'
import { SUBJECTS } from './slides/toolset'

interface Props {
  meta: LessonMeta
  onChange: (meta: LessonMeta) => void
}

export function MetaPanel({ meta, onChange }: Props) {
  function set(key: keyof LessonMeta, value: string) {
    onChange({ ...meta, [key]: value })
  }

  return (
    <div style={{ padding: 32, maxWidth: 680 }}>
      <div style={{ fontSize: 18, fontWeight: 600, color: '#1a1a1a', marginBottom: 24 }}>
        Свойства урока
      </div>

      <Field label="Название урока">
        <input
          value={meta.title}
          onChange={e => set('title', e.target.value)}
          placeholder="Например: Дроби. Сложение и вычитание"
          style={inputStyle}
        />
      </Field>

      <Field label="Предмет">
        <SubjectInput value={meta.subject} onChange={v => set('subject', v)} />
      </Field>

      <Field label="Класс">
        <input
          value={meta.grade}
          onChange={e => set('grade', e.target.value)}
          placeholder="6"
          style={{ ...inputStyle, width: 120 }}
        />
      </Field>

      <Field label="Автор">
        <input
          value={meta.author}
          onChange={e => set('author', e.target.value)}
          placeholder="Иванова А.В."
          style={inputStyle}
        />
      </Field>

      <Field label="Дата">
        <input
          type="date"
          value={meta.createdAt}
          onChange={e => set('createdAt', e.target.value)}
          style={{ ...inputStyle, width: 180 }}
        />
      </Field>
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ marginBottom: 20 }}>
      <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#6b7280', marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.5 }}>
        {label}
      </label>
      {children}
    </div>
  )
}

const inputStyle: React.CSSProperties = {
  width: '100%', padding: '8px 10px', borderRadius: 5,
  border: '1px solid #d1d5db', fontSize: 14, background: '#fff', outline: 'none',
}

/** Free text, plus a list of the main subjects so the name comes out right */
function SubjectInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [open])
  return (
    <div ref={box} style={{ position: 'relative', display: 'flex', gap: 6, width: 360 }}>
      <input value={value} onChange={e => onChange(e.target.value)} placeholder="Математика" style={inputStyle} data-testid="subject" />
      <button type="button" onClick={() => setOpen(o => !o)} data-testid="subject-pick"
        style={{ padding: '0 12px', borderRadius: 5, border: '1px solid #d1d5db', background: '#fff', fontSize: 14, cursor: 'pointer', whiteSpace: 'nowrap' }}>
        Выбрать ▾
      </button>
      {open && (
        <div data-testid="subject-list" style={{
          position: 'absolute', top: '100%', left: 0, right: 0, marginTop: 4, zIndex: 20, maxHeight: 360, overflow: 'auto',
          background: '#fff', border: '1px solid #d1d5db', borderRadius: 6, boxShadow: '0 6px 20px rgba(0,0,0,.12)', padding: 4,
        }}>
          {SUBJECTS.map(s => (
            <div key={s} onClick={() => { onChange(s); setOpen(false) }}
              style={{ padding: '6px 10px', borderRadius: 4, cursor: 'pointer', fontSize: 14, background: s === value ? '#eff6ff' : undefined }}
              onMouseEnter={e => { e.currentTarget.style.background = '#f3f4f6' }}
              onMouseLeave={e => { e.currentTarget.style.background = s === value ? '#eff6ff' : '' }}>
              {s}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
