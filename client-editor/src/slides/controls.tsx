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

// ---------- colors: a palette with the recent colors ----------

/** Grays, then ten bright colors, then their lighter tints and darker shades (like common office palettes) */
const BRIGHT = ['#e53935', '#fb8c00', '#fdd835', '#43a047', '#00acc1', '#1e88e5', '#3949ab', '#8e24aa', '#d81b60', '#6d4c41']
const GRAYS = ['#000000', '#262626', '#434343', '#666666', '#999999', '#b7b7b7', '#cccccc', '#d9d9d9', '#efefef', '#ffffff']
const mix = (hex: string, to: number, t: number) => '#' + [1, 3, 5].map(i => {
  const c = parseInt(hex.slice(i, i + 2), 16)
  return Math.round(c + (to - c) * t).toString(16).padStart(2, '0')
}).join('')
export const PALETTE: string[][] = [
  GRAYS,
  BRIGHT,
  ...[0.8, 0.6, 0.4].map(t => BRIGHT.map(c => mix(c, 255, t))),
  ...[0.25, 0.5].map(t => BRIGHT.map(c => mix(c, 0, t))),
]

const RECENT_KEY = 'colearn.editor.recentColors'
const RECENT_MAX = 20
export function recentColors(): string[] {
  try { const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]'); return Array.isArray(v) ? v.filter(c => /^#[0-9a-f]{6}$/i.test(c)) : [] } catch { return [] }
}
function saveRecent(list: string[]) { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX))) }
/** A chosen color goes to the front of the recent ones */
export function rememberColor(c: string) {
  const v = c.toLowerCase()
  if (!/^#[0-9a-f]{6}$/.test(v)) return
  saveRecent([v, ...recentColors().filter(x => x !== v)])
}

function Swatch({ color, on, title, onClick, onContextMenu, size = 18 }: {
  color: string; on?: boolean; title?: string; onClick: () => void; onContextMenu?: (e: React.MouseEvent) => void; size?: number
}) {
  return (
    <button title={title ?? color} aria-label={title ?? color} onClick={onClick} onContextMenu={onContextMenu} data-color={color}
      style={{
        width: size, height: size, padding: 0, borderRadius: 3, cursor: 'pointer', background: color,
        border: on ? '2px solid #111827' : '1px solid rgba(0,0,0,.2)', boxShadow: on ? '0 0 0 1px #fff inset' : undefined,
      }} />
  )
}

/**
 * A color: a swatch that opens the palette (recent colors, the fixed set, «Любой цвет…» — the browser's
 * picker with its own pipette), and our slide pipette beside it.
 */
export function ColorField({ value, onChange, title, pick }: {
  value: string; onChange: (c: string) => void; title: string; pick?: PickColor
}) {
  const [open, setOpen] = useState(false)
  const [recent, setRecent] = useState<string[]>([])
  const [menuFor, setMenuFor] = useState<string | null>(null) // a recent color whose «remove» is offered
  const ref = useRef<HTMLSpanElement>(null)
  const native = useRef<HTMLInputElement>(null)
  const choose = (c: string, close = true) => { onChange(c); rememberColor(c); setRecent(recentColors()); if (close) setOpen(false) }
  useEffect(() => {
    if (!open) return
    setRecent(recentColors())
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false) } }
    document.addEventListener('mousedown', away)
    window.addEventListener('keydown', esc, true)
    return () => { document.removeEventListener('mousedown', away); window.removeEventListener('keydown', esc, true) }
  }, [open])
  useEffect(() => { if (!open) setMenuFor(null) }, [open])
  // the browser's picker: live while dragging, remembered when it closes
  useEffect(() => {
    const el = native.current
    if (!el) return
    const done = () => { rememberColor(el.value); setRecent(recentColors()) }
    el.addEventListener('change', done)
    return () => el.removeEventListener('change', done)
  }, [open])
  const cur = value.toLowerCase()
  return (
    <span ref={ref} style={{ display: 'inline-flex', alignItems: 'center', gap: 2, position: 'relative' }}>
      <button title={title} aria-label={title} aria-expanded={open} data-testid="color" onClick={() => setOpen(o => !o)}
        style={{ width: 34, height: 22, padding: 2, border: '1px solid #9ca3af', borderRadius: 4, background: '#fff', cursor: 'pointer' }}>
        <span style={{ display: 'block', width: '100%', height: '100%', borderRadius: 2, background: value, border: '1px solid rgba(0,0,0,.15)' }} />
      </button>
      {open && (
        <div role="dialog" aria-label={title} data-testid="palette" onContextMenu={e => e.preventDefault()} style={{
          position: 'absolute', top: '100%', left: 0, zIndex: 100, marginTop: 4, padding: 8, width: 10 * 22 + 8,
          background: '#fff', border: '1px solid #d1d5db', borderRadius: 6, boxShadow: '0 6px 20px rgba(0,0,0,.15)',
        }}>
          {recent.length > 0 && (
            <>
              <div style={{ fontSize: 11, color: '#6b7280', marginBottom: 4 }}>Недавние · правая кнопка — убрать</div>
              <div data-testid="recent-colors" style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
                {recent.map(c => (
                  <span key={c} style={{ position: 'relative' }}>
                    <Swatch color={c} on={c === cur} onClick={() => choose(c)} onContextMenu={e => { e.preventDefault(); setMenuFor(m => (m === c ? null : c)) }} />
                    {menuFor === c && (
                      <button data-testid="recent-remove" onClick={() => { saveRecent(recentColors().filter(x => x !== c)); setRecent(recentColors()); setMenuFor(null) }}
                        style={{ position: 'absolute', top: 20, left: 0, zIndex: 2, whiteSpace: 'nowrap', fontSize: 12, padding: '3px 8px', background: '#fff', border: '1px solid #d1d5db', borderRadius: 4, boxShadow: '0 2px 8px rgba(0,0,0,.15)', cursor: 'pointer' }}>
                        Убрать из недавних
                      </button>
                    )}
                  </span>
                ))}
              </div>
              <div style={{ borderTop: '1px solid #f3f4f6', marginBottom: 6 }} />
            </>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(10, 18px)', gap: 4 }}>
            {PALETTE.flat().map((c, i) => <Swatch key={i} color={c} on={c === cur} onClick={() => choose(c)} />)}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8 }}>
            <button onClick={() => { const el = native.current; if (!el) return; try { el.showPicker() } catch { el.click() } }} data-testid="color-any"
              title="Любой оттенок: палитра браузера (в ней тоже есть пипетка)"
              style={{ flex: 1, fontSize: 12, padding: '3px 6px', border: '1px solid #d1d5db', borderRadius: 4, background: '#fff', cursor: 'pointer', position: 'relative' }}>
              🎨 Любой цвет…
              <input ref={native} type="color" value={value} onChange={e => onChange(e.target.value)} tabIndex={-1} aria-hidden="true"
                style={{ position: 'absolute', left: 4, bottom: 0, width: 1, height: 1, opacity: 0, pointerEvents: 'none', border: 0, padding: 0 }} />
            </button>
            {pick && <button title="Пипетка: взять цвет со слайда (левой кнопкой; правой — отмена)" aria-label={`Пипетка: ${title}`} data-testid="pipette"
              onClick={async () => { setOpen(false); const c = await pick(); if (c) choose(c) }}
              style={{ border: '1px solid #d1d5db', background: '#fff', borderRadius: 4, padding: '3px 6px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', color: '#374151' }}>
              <PipetteIcon />
            </button>}
          </div>
        </div>
      )}
    </span>
  )
}

export interface MenuItem {
  key: string; icon: string; label: string; title?: string; on?: boolean; onClick?: () => void
  /** The menu stays open after the click (steps you repeat, like «one higher») */
  stay?: boolean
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
          position: 'absolute', top: '100%', left: 0, zIndex: 100, marginTop: 4, minWidth: 220, padding: 4,
          background: '#fff', border: '1px solid #d1d5db', borderRadius: 6, boxShadow: '0 6px 20px rgba(0,0,0,.12)',
        }}>
          {sections.map((s, i) => (
            <div key={i} style={{ borderTop: i ? '1px solid #f3f4f6' : undefined, paddingTop: i ? 4 : 0, marginTop: i ? 4 : 0 }}>
              {s.title && <div style={{ fontSize: 11, color: '#9ca3af', padding: '2px 8px' }}>{s.title}</div>}
              {s.items.map(it => it.onColor ? <ColorItem key={it.key} it={it} /> : (
                <button key={it.key} role="menuitem" title={it.title ?? it.label} data-testid={testId ? `${testId}-${it.key}` : undefined}
                  onClick={() => { if (!it.stay) setOpen(false); it.onClick?.() }} style={{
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
