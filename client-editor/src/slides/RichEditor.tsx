// The rich text field over the slide: the browser's own editing (selection, lists, Tab to nest),
// a small toolbar above it. On «Готово» / click away / Esc the HTML goes back to the slide object.
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ColorField } from './controls'
import { BULLETS, NUMBERED, RICH_FONT, RICH_LINE, indentOf, paraGap } from './richtext'
import { seeThrough } from './table'

const SIZES = [16, 20, 24, 28, 32, 36, 40, 48, 56, 64, 72, 80, 96, 120]

export interface RichLook { bg?: string; bgAlpha?: number }

export function RichEditor({ html, size, color, width, bg, bgAlpha, left, top, scale, host, onDone }: {
  html: string; size: number; color: string; width: number; bg?: string; bgAlpha?: number
  /** where the toolbar goes: the editor's props bar */
  host: HTMLElement | null
  /** screen position of the text column's top-left, and slide→screen scale */
  left: number; top: number; scale: number
  onDone: (html: string, look: RichLook) => void
}) {
  const [look, setLookState] = useState<RichLook>({ bg, bgAlpha })
  const lookRef = useRef(look)
  const setLook = (l: RichLook) => { lookRef.current = l; setLookState(l) }
  const [curSize, setCurSize] = useState(size)
  const wrap = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  /** the field and its toolbar (which lives elsewhere on the page) count as one */
  const inside = (n: Node | null) => !!n && (!!wrap.current?.contains(n) || !!bar.current?.contains(n))
  const ed = useRef<HTMLDivElement>(null)
  const saved = useRef<Range | null>(null)
  const done = useRef(false)

  const finish = () => {
    if (done.current) return
    done.current = true
    onDone((ed.current?.innerHTML ?? '').replace(/​/g, ''), lookRef.current)
  }

  useEffect(() => {
    const el = ed.current!
    el.innerHTML = html
    document.execCommand('styleWithCSS', false, 'true')
    el.focus({ preventScroll: true })
    const r = document.createRange()
    r.selectNodeContents(el)
    r.collapse(false)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(r)
    const keep = () => {
      const s = window.getSelection()
      if (!s || !s.rangeCount || !el.contains(s.anchorNode)) return
      saved.current = s.getRangeAt(0).cloneRange()
      const at = s.anchorNode!.nodeType === Node.TEXT_NODE ? s.anchorNode!.parentElement : (s.anchorNode as HTMLElement)
      const px = at ? parseFloat(getComputedStyle(at).fontSize) : NaN
      if (px > 0) setCurSize(Math.round(px))
    }
    document.addEventListener('selectionchange', keep)
    // the press that opened the field may still move the focus: refocus once instead of closing
    let armed = false
    const arm = setTimeout(() => { armed = true; if (!inside(document.activeElement)) el.focus({ preventScroll: true }) }, 200)
    const away = (e: FocusEvent) => {
      if (!(e.target instanceof Node) || !inside(e.target) || inside(e.relatedTarget as Node)) return
      setTimeout(() => {
        if (inside(document.activeElement)) return
        if (armed) finish(); else el.focus({ preventScroll: true })
      })
    }
    document.addEventListener('focusout', away)
    return () => { clearTimeout(arm); document.removeEventListener('selectionchange', keep); document.removeEventListener('focusout', away) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** back into the text, with the selection it had */
  const restore = () => {
    const el = ed.current!
    el.focus({ preventScroll: true })
    if (saved.current) { const s = window.getSelection()!; s.removeAllRanges(); s.addRange(saved.current) }
  }
  const cmd = (name: string, value?: string) => { restore(); document.execCommand(name, false, value) }

  const setSize = (px: number) => {
    setCurSize(px)
    restore()
    const s = window.getSelection()!
    if (!s.rangeCount) return
    const r = s.getRangeAt(0)
    if (r.collapsed) {
      // what is typed next gets the size
      const span = document.createElement('span')
      span.style.fontSize = `${px}px`
      span.textContent = '​'
      r.insertNode(span)
      const n = document.createRange()
      n.setStart(span.firstChild!, 1)
      n.collapse(true)
      s.removeAllRanges(); s.addRange(n)
      return
    }
    document.execCommand('styleWithCSS', false, 'false')
    document.execCommand('fontSize', false, '7')
    document.execCommand('styleWithCSS', false, 'true')
    const fonts = [...ed.current!.querySelectorAll('font[size="7"]')]
    let first: Node | null = null, last: Node | null = null
    for (const f of fonts) {
      const span = document.createElement('span')
      span.style.fontSize = `${px}px`
      while (f.firstChild) span.appendChild(f.firstChild)
      f.replaceWith(span)
      // an inner explicit size would win over the new one
      span.querySelectorAll<HTMLElement>('[style*="font-size"]').forEach(x => { x.style.fontSize = '' })
      first ??= span; last = span
    }
    if (first && last) { const n = document.createRange(); n.setStartBefore(first); n.setEndAfter(last); s.removeAllRanges(); s.addRange(n) }
  }

  /** Make the paragraph a list of this kind (or change the kind of the list it is in) */
  const applyList = (kind: 'ol' | 'ul', css: string | null) => {
    restore()
    const listOf = (): HTMLElement | null => {
      const s = window.getSelection()
      let n: Node | null = s?.anchorNode ?? null
      // the caret may sit on the field itself, before the list it just got
      if (n && n === ed.current && s) n = n.childNodes[s.anchorOffset] ?? n.childNodes[s.anchorOffset - 1] ?? null
      if (n instanceof HTMLElement && n !== ed.current && !n.closest('li')) { const inner = n.querySelector('ol, ul'); if (inner) return inner as HTMLElement }
      while (n && n !== ed.current) { if (n instanceof HTMLElement && (n.tagName === 'OL' || n.tagName === 'UL')) return n; n = n.parentNode }
      return null
    }
    const cur = listOf()
    if (css === null) { // «Убрать список»
      if (cur) document.execCommand(cur.tagName === 'OL' ? 'insertOrderedList' : 'insertUnorderedList')
      return
    }
    if (!cur || cur.tagName.toLowerCase() !== kind) document.execCommand(kind === 'ol' ? 'insertOrderedList' : 'insertUnorderedList')
    const list = listOf()
    if (list) list.style.listStyleType = css
  }

  const inList = () => {
    const s = window.getSelection()
    let n: Node | null = s?.anchorNode ?? null
    while (n && n !== ed.current) { if (n instanceof HTMLElement && n.tagName === 'LI') return true; n = n.parentNode }
    return false
  }

  const ind = indentOf(size), gap = paraGap(size)
  const B = ({ title, on, children }: { title: string; on: () => void; children: React.ReactNode }) => (
    <button type="button" title={title} onMouseDown={e => e.preventDefault()} onClick={on}
      style={{ minWidth: 30, height: 28, padding: '0 6px', border: '1px solid #d1d5db', borderRadius: 4, background: '#fff', cursor: 'pointer', fontSize: 14, color: '#374151' }}>
      {children}
    </button>
  )
  const toolbar = (
      <div ref={bar} data-testid="rich-toolbar" style={{ display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
        <B title="Жирный (Ctrl+B)" on={() => cmd('bold')}><b>Ж</b></B>
        <B title="Курсив (Ctrl+I)" on={() => cmd('italic')}><i style={{ fontFamily: 'serif' }}>К</i></B>
        <B title="Подчёркнутый (Ctrl+U)" on={() => cmd('underline')}><u>Ч</u></B>
        <select value={curSize} title="Размер букв: выделенных или тех, что напишете дальше" data-testid="rich-size"
          onChange={e => { const v = Number(e.target.value); if (v) setSize(v) }}
          style={{ height: 28, border: '1px solid #d1d5db', borderRadius: 4, fontSize: 13 }}>
          {[...new Set([...SIZES, curSize])].sort((a, b) => a - b).map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <ColorField value={color} title="Цвет выделенных букв" onChange={c => cmd('foreColor', c)} />
        <span style={{ width: 1, alignSelf: 'stretch', background: '#d1d5db', margin: '0 2px' }} />
        <ListMenu label="•&nbsp;≡" title="Список с метками: точки, кружки, квадратики, треугольники…" testId="rich-bullets"
          items={BULLETS} onPick={css => applyList('ul', css)} />
        <ListMenu label="1.&nbsp;≡" title="Нумерованный список: цифры, буквы, римские" testId="rich-numbered"
          items={NUMBERED} onPick={css => applyList('ol', css)} />
        <B title="Уровень вглубь (Tab)" on={() => cmd('indent')}>⇥</B>
        <B title="Уровень назад (Shift+Tab)" on={() => cmd('outdent')}>⇤</B>
        <span style={{ width: 1, alignSelf: 'stretch', background: '#d1d5db', margin: '0 2px' }} />
        <B title="По левому краю" on={() => cmd('justifyLeft')}>⇤≡</B>
        <B title="По центру" on={() => cmd('justifyCenter')}>≡</B>
        <B title="По правому краю" on={() => cmd('justifyRight')}>≡⇥</B>
        <B title="По всей ширине" on={() => cmd('justifyFull')}>⇤≡⇥</B>
        <span style={{ width: 1, alignSelf: 'stretch', background: '#d1d5db', margin: '0 2px' }} />
        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, color: '#6b7280' }}>Фон
          <input type="checkbox" checked={!!look.bg} data-testid="rich-edit-bg" onChange={e => setLook({ ...look, bg: e.target.checked ? '#fef9c3' : undefined })} />
        </label>
        {look.bg && <ColorField value={look.bg} title="Цвет фона" onChange={c => setLook({ ...look, bg: c })} />}
        {look.bg && (
          <input type="number" min={0} max={90} step={5} value={look.bgAlpha ?? 0} title="Прозрачность фона в процентах: 0 — сплошной, 90 — почти не виден"
            data-testid="rich-edit-bg-alpha" onChange={e => setLook({ ...look, bgAlpha: Math.max(0, Math.min(90, Math.round(Number(e.target.value) || 0))) })}
            style={{ width: 48, height: 26, border: '1px solid #d1d5db', borderRadius: 4, fontSize: 13 }} />
        )}
        <span style={{ width: 1, alignSelf: 'stretch', background: '#d1d5db', margin: '0 2px' }} />
        <button type="button" data-testid="rich-done" title="Готово (Esc, Ctrl+Enter или клик мимо)" onMouseDown={e => e.preventDefault()} onClick={finish}
          style={{ height: 28, padding: '0 10px', border: 'none', borderRadius: 4, background: '#2563eb', color: '#fff', cursor: 'pointer', fontSize: 13 }}>✓ Готово</button>
      </div>
  )
  return (
    <div ref={wrap} data-testid="rich-editor" style={{ position: 'fixed', left, top, zIndex: 60 }}>
      <style>{`
        .rich-edit ul, .rich-edit ol { margin: 0; padding-left: ${ind}px }
        .rich-edit div, .rich-edit p, .rich-edit li { margin: 0 0 ${gap}px }
        .rich-edit [style*="justify"] { text-align-last: left }
        .rich-edit ul ul, .rich-edit ol ul { list-style-type: circle }
        .rich-edit ul ul ul, .rich-edit ol ul ul { list-style-type: square }
        .rich-edit ol ol { list-style-type: lower-alpha }
        .rich-edit ol ol ol { list-style-type: lower-roman }
      `}</style>
      {host && createPortal(toolbar, host)}
      <div ref={ed} className="rich-edit" data-testid="rich-text" contentEditable suppressContentEditableWarning
        onKeyDown={e => {
          e.stopPropagation()
          if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); finish() }
          else if (e.key === 'Tab') { e.preventDefault(); if (inList()) document.execCommand(e.shiftKey ? 'outdent' : 'indent') }
        }}
        onPaste={e => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')) }}
        style={{
          width, minHeight: size * RICH_LINE, transform: `scale(${scale})`, transformOrigin: '0 0',
          fontSize: size, fontFamily: RICH_FONT, color, lineHeight: RICH_LINE, outline: '2px dashed #4a90e2', outlineOffset: 6,
          background: look.bg ? seeThrough(look.bg, look.bgAlpha) : 'rgba(255,255,255,0.92)', wordBreak: 'break-word', cursor: 'text',
        }} />
    </div>
  )
}

/** A list button with its kinds in a drop-down; the text keeps its selection while you pick */
function ListMenu({ label, title, testId, items, onPick }: {
  label: string; title: string; testId: string; items: { css: string; label: string }[]; onPick: (css: string | null) => void
}) {
  const [open, setOpen] = useState(false)
  const pick = (css: string | null) => { setOpen(false); onPick(css) }
  const item: React.CSSProperties = { display: 'block', width: '100%', textAlign: 'left', padding: '5px 10px', border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 14, whiteSpace: 'nowrap' }
  return (
    <span style={{ position: 'relative' }}>
      <button type="button" title={title} data-testid={testId} onMouseDown={e => e.preventDefault()} onClick={() => setOpen(o => !o)}
        style={{ minWidth: 30, height: 28, padding: '0 6px', border: '1px solid #d1d5db', borderRadius: 4, background: open ? '#dbeafe' : '#fff', cursor: 'pointer', fontSize: 14, color: '#374151' }}>
        <span dangerouslySetInnerHTML={{ __html: label }} /> ▾
      </button>
      {open && (
        <div role="menu" style={{ position: 'absolute', top: '100%', left: 0, marginTop: 4, zIndex: 100, minWidth: 140, padding: 4, background: '#fff', border: '1px solid #d1d5db', borderRadius: 6, boxShadow: '0 6px 20px rgba(0,0,0,.12)' }}>
          {items.map(it => (
            <button key={it.css} type="button" role="menuitem" data-testid={`${testId}-${it.css.replace(/[^a-z]/g, '') || it.label}`}
              onMouseDown={e => e.preventDefault()} onClick={() => pick(it.css)} style={item}
              onMouseEnter={e => { e.currentTarget.style.background = '#f3f4f6' }} onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}>
              {it.label}
            </button>
          ))}
          <div style={{ borderTop: '1px solid #f3f4f6', margin: '4px 0' }} />
          <button type="button" role="menuitem" onMouseDown={e => e.preventDefault()} onClick={() => pick(null)} style={{ ...item, color: '#6b7280', fontSize: 13 }}>Убрать список</button>
        </div>
      )}
    </span>
  )
}
