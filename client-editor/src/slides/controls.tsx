// Small editor controls: color field with a pipette, drop-down tool menu.
import { useEffect, useRef, useState } from 'react'

/** Picks a color with the slide pipette. Resolves to #rrggbb, or null if cancelled */
export type PickColor = () => Promise<string | null>

/** A pipette (eyedropper) drawn like the one in the browser's color picker */
export function PipetteIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <path d="M20.7 5.6 18.4 3.3a1 1 0 0 0-1.4 0l-3.1 3.1-1.9-1.9-1.4 1.4 1.4 1.4L3 16.3V21h4.7l9-9 1.4 1.4 1.4-1.4-1.9-1.9 3.1-3.1a1 1 0 0 0 0-1.4ZM6.9 19H5v-1.9l8.1-8.1 1.9 1.9Z" />
    </svg>
  )
}

export function ColorField({ value, onChange, title, pick }: {
  value: string; onChange: (c: string) => void; title: string; pick: PickColor
}) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
      <input type="color" value={value} onChange={e => onChange(e.target.value)} title={title} />
      <button title="Пипетка: взять цвет со слайда (левой кнопкой; правой — отмена)" aria-label={`Пипетка: ${title}`} data-testid="pipette"
        onClick={async () => { const c = await pick(); if (c) onChange(c) }}
        style={{ border: '1px solid #d1d5db', background: '#fff', borderRadius: 4, padding: '2px 4px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', color: '#374151' }}>
        <PipetteIcon />
      </button>
    </span>
  )
}

export interface MenuItem {
  key: string; icon: string; label: string; title?: string; on?: boolean; onClick?: () => void
  /** A color item: opens the browser's color picker (it has its own pipette); the menu stays open */
  color?: string; onColor?: (c: string) => void
}

function ColorItem({ it }: { it: MenuItem }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <button role="menuitem" title={it.title ?? it.label} data-testid={`menu-color-${it.key}`}
      onClick={() => { const el = input.current; if (!el) return; try { el.showPicker() } catch { el.click() } }}
      style={{ ...itemStyle, background: 'transparent', position: 'relative' }}>
      <span style={{ width: 28, display: 'flex', justifyContent: 'center' }}>
        <span style={{ width: 16, height: 16, borderRadius: 3, border: '1px solid #9ca3af', background: it.color }} />
      </span>
      {it.label}
      <input ref={input} type="color" value={it.color} onChange={e => it.onColor?.(e.target.value)} tabIndex={-1} aria-hidden="true"
        style={{ position: 'absolute', left: 8, bottom: 0, width: 1, height: 1, opacity: 0, pointerEvents: 'none', border: 0, padding: 0 }} />
    </button>
  )
}

const itemStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left', padding: '5px 8px', fontSize: 13,
  border: 'none', borderRadius: 4, cursor: 'pointer', color: '#111827',
}

/** Toolbar button with a drop-down list; `sections` are separated by a line */
export function ToolMenu({ label, title, on, sections, testId }: {
  label: React.ReactNode; title: string; on?: boolean; sections: { title?: string; items: MenuItem[] }[]; testId?: string
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  return (
    <span ref={ref} style={{ position: 'relative' }}>
      <button title={title} aria-label={title} aria-expanded={open} data-testid={testId} onClick={() => setOpen(o => !o)} style={{
        padding: '4px 10px', borderRadius: 4, fontSize: 13, color: '#374151',
        border: `1px solid ${on ? '#4a90e2' : '#d1d5db'}`, background: on ? '#dbeafe' : '#fff',
      }}>{label} ▾</button>
      {open && (
        <div role="menu" style={{
          position: 'absolute', top: '100%', left: 0, zIndex: 20, marginTop: 4, minWidth: 220, padding: 4,
          background: '#fff', border: '1px solid #d1d5db', borderRadius: 6, boxShadow: '0 6px 20px rgba(0,0,0,.12)',
        }}>
          {sections.map((s, i) => (
            <div key={i} style={{ borderTop: i ? '1px solid #f3f4f6' : undefined, paddingTop: i ? 4 : 0, marginTop: i ? 4 : 0 }}>
              {s.title && <div style={{ fontSize: 11, color: '#9ca3af', padding: '2px 8px' }}>{s.title}</div>}
              {s.items.map(it => it.onColor ? <ColorItem key={it.key} it={it} /> : (
                <button key={it.key} role="menuitem" title={it.title ?? it.label} onClick={() => { setOpen(false); it.onClick?.() }} style={{
                  ...itemStyle, background: it.on ? '#dbeafe' : 'transparent',
                }}>
                  <span style={{ width: 28, textAlign: 'center', color: '#1d4ed8' }}>{it.icon}</span>{it.label}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </span>
  )
}
