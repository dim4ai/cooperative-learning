// The rich text field over the slide: the browser's own editing (selection, lists, Tab to nest),
// a small toolbar above it. On «Готово» / click away / Esc the HTML goes back to the slide object.
import { useEffect, useRef } from 'react'
import { ColorField } from './controls'
import { RICH_FONT, RICH_LINE, indentOf, paraGap } from './richtext'

const SIZES = [16, 20, 24, 28, 32, 36, 40, 48, 56, 64, 72, 80, 96, 120]

export function RichEditor({ html, size, color, width, bg, left, top, scale, onDone }: {
  html: string; size: number; color: string; width: number; bg?: string
  /** screen position of the text column's top-left, and slide→screen scale */
  left: number; top: number; scale: number
  onDone: (html: string) => void
}) {
  const wrap = useRef<HTMLDivElement>(null)
  const ed = useRef<HTMLDivElement>(null)
  const saved = useRef<Range | null>(null)
  const done = useRef(false)

  const finish = () => {
    if (done.current) return
    done.current = true
    onDone((ed.current?.innerHTML ?? '').replace(/​/g, ''))
  }

  useEffect(() => {
    const el = ed.current!
    el.innerHTML = html
    document.execCommand('styleWithCSS', false, 'true')
    el.focus()
    const r = document.createRange()
    r.selectNodeContents(el)
    r.collapse(false)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(r)
    const keep = () => {
      const s = window.getSelection()
      if (s && s.rangeCount && el.contains(s.anchorNode)) saved.current = s.getRangeAt(0).cloneRange()
    }
    document.addEventListener('selectionchange', keep)
    // the press that opened the field may still move the focus: refocus once instead of closing
    let armed = false
    const arm = setTimeout(() => { armed = true; if (!wrap.current?.contains(document.activeElement)) el.focus() }, 200)
    const away = (e: FocusEvent) => {
      if (wrap.current?.contains(e.relatedTarget as Node)) return
      setTimeout(() => {
        if (wrap.current?.contains(document.activeElement)) return
        if (armed) finish(); else el.focus()
      })
    }
    const w = wrap.current!
    w.addEventListener('focusout', away)
    return () => { clearTimeout(arm); document.removeEventListener('selectionchange', keep); w.removeEventListener('focusout', away) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** back into the text, with the selection it had */
  const restore = () => {
    const el = ed.current!
    el.focus()
    if (saved.current) { const s = window.getSelection()!; s.removeAllRanges(); s.addRange(saved.current) }
  }
  const cmd = (name: string, value?: string) => { restore(); document.execCommand(name, false, value) }

  const setSize = (px: number) => {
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
  return (
    <div ref={wrap} data-testid="rich-editor" style={{ position: 'fixed', left, top, zIndex: 60 }}>
      <style>{`
        .rich-edit ul, .rich-edit ol { margin: 0; padding-left: ${ind}px }
        .rich-edit div, .rich-edit p, .rich-edit li { margin: 0 0 ${gap}px }
        .rich-edit ul ul, .rich-edit ol ul { list-style-type: circle }
        .rich-edit ul ul ul, .rich-edit ol ul ul { list-style-type: square }
        .rich-edit ol ol { list-style-type: lower-alpha }
        .rich-edit ol ol ol { list-style-type: lower-roman }
      `}</style>
      <div data-testid="rich-toolbar" style={{
        position: 'absolute', left: 0, bottom: '100%', marginBottom: 6 + 4, display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'nowrap',
        padding: 4, background: '#f9fafb', border: '1px solid #d1d5db', borderRadius: 6, boxShadow: '0 4px 14px rgba(0,0,0,.12)', whiteSpace: 'nowrap',
      }}>
        <B title="Жирный (Ctrl+B)" on={() => cmd('bold')}><b>Ж</b></B>
        <B title="Курсив (Ctrl+I)" on={() => cmd('italic')}><i style={{ fontFamily: 'serif' }}>К</i></B>
        <B title="Подчёркнутый (Ctrl+U)" on={() => cmd('underline')}><u>Ч</u></B>
        <select value="" title="Размер букв: выделенных или тех, что напишете дальше" data-testid="rich-size"
          onChange={e => { const v = Number(e.target.value); if (v) setSize(v) }}
          style={{ height: 28, border: '1px solid #d1d5db', borderRadius: 4, fontSize: 13 }}>
          <option value="">Размер</option>
          {SIZES.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <ColorField value={color} title="Цвет выделенных букв" onChange={c => cmd('foreColor', c)} />
        <span style={{ width: 1, alignSelf: 'stretch', background: '#d1d5db', margin: '0 2px' }} />
        <B title="Список с точками" on={() => cmd('insertUnorderedList')}>•&nbsp;≡</B>
        <B title="Нумерованный список" on={() => cmd('insertOrderedList')}>1.&nbsp;≡</B>
        <B title="Уровень вглубь (Tab)" on={() => cmd('indent')}>⇥</B>
        <B title="Уровень назад (Shift+Tab)" on={() => cmd('outdent')}>⇤</B>
        <span style={{ width: 1, alignSelf: 'stretch', background: '#d1d5db', margin: '0 2px' }} />
        <B title="По левому краю" on={() => cmd('justifyLeft')}>⇤≡</B>
        <B title="По центру" on={() => cmd('justifyCenter')}>≡</B>
        <B title="По правому краю" on={() => cmd('justifyRight')}>≡⇥</B>
        <span style={{ width: 1, alignSelf: 'stretch', background: '#d1d5db', margin: '0 2px' }} />
        <button type="button" data-testid="rich-done" title="Готово (Esc, Ctrl+Enter или клик мимо)" onMouseDown={e => e.preventDefault()} onClick={finish}
          style={{ height: 28, padding: '0 10px', border: 'none', borderRadius: 4, background: '#2563eb', color: '#fff', cursor: 'pointer', fontSize: 13 }}>✓ Готово</button>
      </div>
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
          background: bg ?? 'rgba(255,255,255,0.92)', wordBreak: 'break-word', cursor: 'text',
        }} />
    </div>
  )
}
