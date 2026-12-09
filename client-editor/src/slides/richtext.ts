// Rich text: a text box with bold/italic/size/color per letter, bullet and numbered lists (nested),
// paragraphs aligned left/center/right. Like a table, it is a Group built from an editor-only recipe
// (`rich`: the HTML the editor's text field produced); on the lesson it is plain Fabric textboxes.
import { Group, Rect, Textbox, type FabricObject } from 'fabric'
import { seeThrough } from './table'

export interface RichSpec {
  html: string
  /** width of the text column (slide units); the height follows the text */
  w: number
  /** base letters: size and color where the HTML does not say otherwise */
  size: number
  color: string
  bg?: string
  /** background transparency, % (0 — solid) */
  bgAlpha?: number
}

export const RICH_DEFAULT: Omit<RichSpec, 'html'> = { w: 640, size: 40, color: '#1a1a1a' }

/** Texts usually come in series: a new one takes the last text's size, color and background */
const LOOK_KEY = 'colearn.editor.textLook'
type Look = Pick<RichSpec, 'size' | 'color' | 'bg' | 'bgAlpha'>
export function richStart(): Omit<RichSpec, 'html'> {
  try {
    const l = JSON.parse(localStorage.getItem(LOOK_KEY) ?? '{}') as Partial<Look>
    return { ...RICH_DEFAULT, ...(l.size ? { size: l.size } : {}), ...(l.color ? { color: l.color } : {}), ...(l.bg ? { bg: l.bg, bgAlpha: l.bgAlpha } : {}) }
  } catch { return { ...RICH_DEFAULT } }
}
export function rememberRichLook(spec: Look & { html?: string }) {
  // letters sized or colored all at once in the field count as the text's own
  const first = spec.html ? parseRich(spec.html).flatMap(p => p.runs).find(r => r.text.trim()) : undefined
  const l: Look = { size: first?.size ?? spec.size, color: first?.color ?? spec.color, bg: spec.bg, bgAlpha: spec.bgAlpha }
  localStorage.setItem(LOOK_KEY, JSON.stringify(l))
}
export const RICH_FONT = 'sans-serif'
export const RICH_LINE = 1.16
/** room around the text when it has a background */
export const RICH_PAD = 12
/** indent per list level, in base letters */
export const indentOf = (size: number) => size * 1.5
export const paraGap = (size: number) => size * 0.25

interface Run { text: string; bold?: boolean; italic?: boolean; underline?: boolean; size?: number; color?: string }
export interface Para { runs: Run[]; list?: 'ul' | 'ol'; level: number; align: 'left' | 'center' | 'right' | 'justify'; /** the list's CSS list-style-type, if chosen */ mark?: string }

type Style = Omit<Run, 'text'>

/** The editor's HTML → paragraphs. Knows only what the editor's toolbar makes; anything else is plain text. */
export function parseRich(html: string): Para[] {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
  const out: Para[] = []
  let cur: Para | null = null
  const open = (p: Omit<Para, 'runs'>) => { cur = { runs: [], ...p }; out.push(cur) }
  const flush = () => { cur = null }

  const styleOf = (el: HTMLElement, base: Style): Style => {
    const s: Style = { ...base }
    const tag = el.tagName
    if (tag === 'B' || tag === 'STRONG') s.bold = true
    if (tag === 'I' || tag === 'EM') s.italic = true
    if (tag === 'U') s.underline = true
    const st = el.style
    if (st.fontWeight) s.bold = st.fontWeight === 'bold' || Number(st.fontWeight) >= 600
    if (st.fontStyle) s.italic = st.fontStyle === 'italic'
    if (st.textDecorationLine || st.textDecoration) s.underline = (st.textDecorationLine || st.textDecoration).includes('underline')
    const px = parseFloat(st.fontSize)
    if (st.fontSize.endsWith('px') && px > 0) s.size = px
    if (st.color) s.color = st.color
    if (tag === 'FONT' && el.getAttribute('color')) s.color = el.getAttribute('color')!
    return s
  }
  const alignOf = (el: HTMLElement, fallback: Para['align']): Para['align'] => {
    const a = el.style.textAlign || el.getAttribute('align') || ''
    return a === 'center' || a === 'right' || a === 'justify' ? a : a === 'left' ? 'left' : fallback
  }

  const inline = (n: Node, s: Style, ctx: Omit<Para, 'runs'>) => {
    if (n.nodeType === Node.TEXT_NODE) {
      const text = (n.textContent ?? '').replace(/\s+/g, ' ')
      if (!text) return
      if (!cur) open(ctx)
      cur!.runs.push({ text, ...s })
      return
    }
    if (!(n instanceof HTMLElement)) return
    const tag = n.tagName
    if (tag === 'BR') {
      // a lone <br> keeps an empty line; the last <br> of a block is only the browser's filler
      if (!cur) open(ctx)
      if (n.nextSibling || !cur!.runs.length) cur!.runs.push({ text: '\n', ...s })
      return
    }
    if (tag === 'UL' || tag === 'OL') { flush(); list(n, ctx.level + 1, tag === 'UL' ? 'ul' : 'ol', s, ctx.align); flush(); return }
    if (tag === 'LI') { flush(); open({ ...ctx, align: alignOf(n, ctx.align) }); n.childNodes.forEach(c => inline(c, styleOf(n, s), ctx)); flush(); return }
    if (/^(DIV|P|H[1-6]|BLOCKQUOTE)$/.test(tag)) {
      flush()
      const sub = { ...ctx, align: alignOf(n, ctx.align) }
      const st = styleOf(n, s)
      n.childNodes.forEach(c => inline(c, st, sub))
      if (!cur && !n.childNodes.length) open(sub)
      flush()
      return
    }
    const st = styleOf(n, s)
    n.childNodes.forEach(c => inline(c, st, ctx))
  }
  const list = (el: HTMLElement, level: number, kind: 'ul' | 'ol', s: Style, align: Para['align']) => {
    const mark = el.style.listStyleType || undefined
    el.childNodes.forEach(c => {
      if (c instanceof HTMLElement && (c.tagName === 'UL' || c.tagName === 'OL')) { flush(); list(c, level + 1, c.tagName === 'UL' ? 'ul' : 'ol', s, align); flush() }
      else if (c instanceof HTMLElement && c.tagName === 'LI') {
        flush()
        const ctx = { list: kind, level, align: alignOf(c, align), mark }
        open(ctx)
        const st = styleOf(c, s)
        c.childNodes.forEach(k => {
          if (k instanceof HTMLElement && (k.tagName === 'UL' || k.tagName === 'OL')) { flush(); list(k, level + 1, k.tagName === 'UL' ? 'ul' : 'ol', st, align); flush() }
          else { if (!cur) open(ctx); inline(k, st, ctx) }
        })
        flush()
      } else inline(c, s, { list: kind, level, align, mark })
    })
  }

  doc.body.childNodes.forEach(n => inline(n, {}, { level: 0, align: 'left' }))
  // trim spaces the HTML had around lines
  for (const p of out) {
    if (p.runs.length) { p.runs[0].text = p.runs[0].text.replace(/^ +/, ''); const l = p.runs[p.runs.length - 1]; l.text = l.text.replace(/ +$/, '') }
  }
  return out
}

const ROMAN = [[10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']] as const
const roman = (n: number) => { let s = ''; for (const [v, r] of ROMAN) while (n >= v) { s += r; n -= v } return s }
const alpha = (n: number) => { let s = ''; while (n > 0) { n--; s = String.fromCharCode(97 + (n % 26)) + s; n = Math.floor(n / 26) } return s }
/** List kinds the editor offers: CSS list-style-type → how it looks */
export const NUMBERED = [
  { css: 'decimal', label: '1. 2. 3.' }, { css: 'lower-alpha', label: 'a. b. c.' }, { css: 'upper-alpha', label: 'A. B. C.' },
  { css: 'lower-roman', label: 'i. ii. iii.' }, { css: 'upper-roman', label: 'I. II. III.' },
]
export const BULLETS = [
  { css: 'disc', label: '•' }, { css: 'circle', label: '◦' }, { css: 'square', label: '▪' },
  { css: '"▫  "', label: '▫' }, { css: '"▸  "', label: '▸' }, { css: '"–  "', label: '–' },
]

/** Markers as the browser shows them in the editor: the list's own kind, else 1. a. i. and • ◦ ▪ by level */
function marker(kind: 'ul' | 'ol', level: number, n: number, css?: string) {
  if (css) {
    const q = /^["'](.*)["']$/.exec(css)
    if (q) return q[1].trim()
    switch (css) {
      case 'decimal': return `${n}.`
      case 'lower-alpha': case 'lower-latin': return `${alpha(n)}.`
      case 'upper-alpha': case 'upper-latin': return `${alpha(n).toUpperCase()}.`
      case 'lower-roman': return `${roman(n)}.`
      case 'upper-roman': return `${roman(n).toUpperCase()}.`
      case 'disc': return '•'
      case 'circle': return '◦'
      case 'square': return '▪'
    }
  }
  const k = (level - 1) % 3
  if (kind === 'ul') return ['•', '◦', '▪'][k]
  return (k === 0 ? String(n) : k === 1 ? alpha(n) : roman(n)) + '.'
}

/** Paragraphs → one Group: a background rect (always, maybe clear — it fixes the box), then markers and texts */
export function buildRich(spec: RichSpec): Group {
  const paras = parseRich(spec.html)
  const W = spec.w
  const ind = indentOf(spec.size)
  const parts: FabricObject[] = []
  const counters: number[] = []
  let y = 0
  paras.forEach((p, pi) => {
    // numbering: a run of list items; a deeper level starts its own count, leaving one resets it
    if (!p.list) counters.length = 0
    else { counters.length = p.level; counters[p.level - 1] = (counters[p.level - 1] ?? 0) + 1 }
    const left = p.list ? p.level * ind : 0
    const text = p.runs.map(r => r.text).join('')
    const first = p.runs.find(r => r.text.trim()) ?? p.runs[0]
    const firstSize = first?.size ?? spec.size
    const styles: Record<number, Record<number, Record<string, unknown>>> = {}
    let line = 0, ch = 0
    for (const r of p.runs) {
      for (const c of r.text) {
        if (c === '\n') { line++; ch = 0; continue }
        const st: Record<string, unknown> = {}
        if (r.bold) st.fontWeight = 'bold'
        if (r.italic) st.fontStyle = 'italic'
        if (r.underline) st.underline = true
        if (r.size) st.fontSize = r.size
        if (r.color) st.fill = r.color
        if (Object.keys(st).length) (styles[line] ??= {})[ch] = st
        ch++
      }
    }
    const body = new Textbox(text || ' ', {
      left, top: y, width: Math.max(20, W - left), originX: 'left', originY: 'top',
      fontSize: spec.size, fontFamily: RICH_FONT, fill: spec.color, textAlign: p.align === 'justify' ? 'justify' : p.list ? 'left' : p.align, lineHeight: RICH_LINE, styles,
    })
    if (!text.trim() && first?.size) body.set({ fontSize: first.size })
    parts.push(body)
    if (p.list) {
      const m = marker(p.list, p.level, counters[p.level - 1], p.mark)
      parts.push(new Textbox(m, {
        left: left - ind, top: y, width: ind * 0.85, originX: 'left', originY: 'top', textAlign: 'right',
        fontSize: firstSize, fontFamily: RICH_FONT, fill: first?.color ?? spec.color, lineHeight: RICH_LINE,
        fontWeight: first?.bold ? 'bold' : 'normal',
      }))
    }
    y += body.height + (pi < paras.length - 1 ? paraGap(spec.size) : 0)
  })
  const H = Math.max(y, spec.size * RICH_LINE)
  // a word longer than the column widens its paragraph: the box (and the recipe) widen with it
  const widest = Math.max(W, ...parts.map(o => o.left + o.width))
  if (widest > W + 0.5) return buildRich({ ...spec, w: Math.ceil(widest) })
  const pad = RICH_PAD
  const box = new Rect({
    left: -pad, top: -pad, width: W + 2 * pad, height: H + 2 * pad, originX: 'left', originY: 'top', strokeWidth: 0,
    fill: spec.bg ? seeThrough(spec.bg, spec.bgAlpha) : 'rgba(0,0,0,0)',
  })
  const g = new Group([box, ...parts])
  ;(g as FabricObject & { rich?: RichSpec }).rich = { ...spec }
  return g
}

/** Top-left of the text column in the group's own coordinates (the box rect sits RICH_PAD around it) */
export function richOrigin(g: Group) {
  const box = g.getObjects()[0]
  const tl = box.translateToOriginPoint(box.getRelativeCenterPoint(), 'left', 'top')
  return { x: tl.x + RICH_PAD, y: tl.y + RICH_PAD }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** A plain text box → the editor's HTML (one block per line, its whole-box bold/italic kept) */
export function htmlFromText(t: Textbox): { html: string; size: number; color: string; align: Para['align'] } {
  const wrap = (s: string) => {
    let h = esc(s) || '<br>'
    if (t.fontWeight === 'bold' || Number(t.fontWeight) >= 600) h = `<b>${h}</b>`
    if (t.fontStyle === 'italic') h = `<i>${h}</i>`
    return h
  }
  const align = t.textAlign === 'center' || t.textAlign === 'right' ? t.textAlign : 'left'
  const st = align === 'left' ? '' : ` style="text-align: ${align};"`
  const html = t.text.split('\n').map(l => `<div${st}>${wrap(l)}</div>`).join('')
  return { html, size: Math.round(t.fontSize * Math.abs(t.scaleY)), color: typeof t.fill === 'string' ? t.fill : '#1a1a1a', align }
}

/** Nothing but blanks */
export const richEmpty = (html: string) => parseRich(html).every(p => !p.runs.some(r => r.text.trim()))
