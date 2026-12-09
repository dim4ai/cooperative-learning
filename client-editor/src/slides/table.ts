// Table for preparing a slide: equal cells, a header row, text in cells. Editor-only:
// in the lesson it is a plain group of a frame, lines and texts — students see a picture.
// The recipe (`table`) stays on the group so the editor can rebuild it: more columns,
// stretched frame (lines stay thin, cells stay equal), new cell text.
import { Group, Path, Rect, Textbox, type FabricObject } from 'fabric'

export interface TableSpec {
  cols: number
  rows: number
  header: boolean
  /** row by row, cols × rows */
  cells: string[]
  w: number
  h: number
  fontSize: number
  stroke: string
  strokeWidth: number
  headerFill: string
  color: string
  /** shares of the width per column / of the height per row (sum 1); absent — equal */
  colW?: number[]
  rowH?: number[]
  /** background of the cells (the header has its own color); absent — none */
  fill?: string
  /** transparency of the background and the header, 0…100 % (the lines and texts stay solid) */
  fillAlpha?: number
  /** merged cells: top-left row/column and how many rows/columns they span */
  merges?: Merge[]
}

export interface Merge { r: number; c: number; rs: number; cs: number }

const inMerge = (m: Merge, r: number, c: number) => r >= m.r && r < m.r + m.rs && c >= m.c && c < m.c + m.cs

/** The merge a cell belongs to, if any */
export function mergeOf(t: TableSpec, i: number): Merge | undefined {
  const r = Math.floor(i / t.cols), c = i % t.cols
  return t.merges?.find(m => inMerge(m, r, c))
}

/** Hidden under a merge (every cell of it but the top-left one) */
export function isCovered(t: TableSpec, i: number): boolean {
  const m = mergeOf(t, i)
  return !!m && i !== m.r * t.cols + m.c
}

export const DEFAULT_TABLE: TableSpec = {
  cols: 3, rows: 4, header: true, cells: Array(12).fill(''), w: 960, h: 400,
  fontSize: 32, stroke: '#334155', strokeWidth: 2, headerFill: '#e0e7ff', color: '#1a1a1a', fill: '#ffffff', fillAlpha: 0,
}

/** #rrggbb with the table's background transparency */
export function seeThrough(hex: string, transparency = 0): string {
  const n = parseInt(hex.slice(1, 7), 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${Math.max(0, Math.min(1, 1 - transparency / 100))})`
}

export const MAX_COLS = 12
export const MAX_ROWS = 20
const PAD = 8

/** Shares that are usable for n parts: given ones if they fit, else equal */
function shares(given: number[] | undefined, n: number): number[] {
  if (given?.length === n && given.every(x => x > 0)) { const s = given.reduce((a, b) => a + b, 0); return given.map(x => x / s) }
  return Array(n).fill(1 / n)
}

/** Edges of columns (x) and rows (y), relative to the table's center: cols+1 / rows+1 numbers */
export function tableEdges(t: TableSpec): { xs: number[]; ys: number[] } {
  const acc = (parts: number[], size: number) => { const out = [-size / 2]; for (const p of parts) out.push(out[out.length - 1] + p * size); return out }
  return { xs: acc(shares(t.colW, t.cols), t.w), ys: acc(shares(t.rowH, t.rows), t.h) }
}

/** Cell i (a merged one — whole): center and size, relative to the table's center */
export function cellBox(t: TableSpec, i: number) {
  const { xs, ys } = tableEdges(t)
  const m = mergeOf(t, i)
  const c = m ? m.c : i % t.cols, r = m ? m.r : Math.floor(i / t.cols)
  const c2 = m ? m.c + m.cs : c + 1, r2 = m ? m.r + m.rs : r + 1
  return { x: (xs[c] + xs[c2]) / 2, y: (ys[r] + ys[r2]) / 2, w: xs[c2] - xs[c], h: ys[r2] - ys[r] }
}

/** Cell under a point without looking at merges: row, column; null outside */
export function gridAt(t: TableSpec, x: number, y: number): { r: number; c: number } | null {
  const { xs, ys } = tableEdges(t)
  const c = xs.findIndex((e, k) => k < t.cols && x >= e && x < xs[k + 1])
  const r = ys.findIndex((e, k) => k < t.rows && y >= e && y < ys[k + 1])
  return c < 0 || r < 0 ? null : { r, c }
}

/** Merge the rectangle of cells between two corners (grown over merges it cuts); texts join in the top-left */
export function mergeCells(t: TableSpec, a: { r: number; c: number }, b: { r: number; c: number }): Partial<TableSpec> {
  let box = { r: Math.min(a.r, b.r), c: Math.min(a.c, b.c), r2: Math.max(a.r, b.r) + 1, c2: Math.max(a.c, b.c) + 1 }
  const merges = t.merges ?? []
  for (let grown = true; grown;) {
    grown = false
    for (const m of merges) {
      const cuts = m.r < box.r2 && m.r + m.rs > box.r && m.c < box.c2 && m.c + m.cs > box.c
      if (!cuts) continue
      const nb = { r: Math.min(box.r, m.r), c: Math.min(box.c, m.c), r2: Math.max(box.r2, m.r + m.rs), c2: Math.max(box.c2, m.c + m.cs) }
      if (nb.r !== box.r || nb.c !== box.c || nb.r2 !== box.r2 || nb.c2 !== box.c2) { box = nb; grown = true }
    }
  }
  const m: Merge = { r: box.r, c: box.c, rs: box.r2 - box.r, cs: box.c2 - box.c }
  if (m.rs * m.cs < 2) return {}
  const cells = [...t.cells]
  const texts: string[] = []
  for (let r = m.r; r < m.r + m.rs; r++) for (let c = m.c; c < m.c + m.cs; c++) {
    const i = r * t.cols + c
    if (cells[i]?.trim()) texts.push(cells[i].trim())
    cells[i] = ''
  }
  cells[m.r * t.cols + m.c] = texts.join(' ')
  return { cells, merges: [...merges.filter(x => !inMerge(m, x.r, x.c)), m] }
}

/** Split the merge cell i belongs to */
export function unmergeCell(t: TableSpec, i: number): Partial<TableSpec> {
  const m = mergeOf(t, i)
  return m ? { merges: (t.merges ?? []).filter(x => x !== m) } : {}
}

/** Index of the cell at a point relative to the table's center; -1 outside */
export function cellAt(t: TableSpec, x: number, y: number): number {
  const g = gridAt(t, x, y)
  if (!g) return -1
  const m = mergeOf(t, g.r * t.cols + g.c)
  return m ? m.r * t.cols + m.c : g.r * t.cols + g.c
}

/** New column/row count: texts stay in their row/column, kept columns/rows keep their size */
export function resizeTable(t: TableSpec, cols: number, rows: number): Partial<TableSpec> {
  const cells: string[] = []
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) cells.push(r < t.rows && c < t.cols ? t.cells[r * t.cols + c] ?? '' : '')
  const grow = (old: number[], n: number) => Array.from({ length: n }, (_, k) => old[k] ?? 1 / Math.max(1, old.length))
  // merges cut by the new edge shrink; those left as one cell go
  const merges = (t.merges ?? [])
    .map(m => ({ ...m, rs: Math.min(m.rs, rows - m.r), cs: Math.min(m.cs, cols - m.c) }))
    .filter(m => m.rs > 0 && m.cs > 0 && m.rs * m.cs > 1)
  return { cols, rows, cells, merges, colW: grow(shares(t.colW, t.cols), cols), rowH: grow(shares(t.rowH, t.rows), rows) }
}

/** Shares after the edge between parts k and k+1 moved by d (in px of a table `size` long); each part ≥ min px */
export function moveEdge(parts: number[], k: number, d: number, size: number, min = 24): number[] {
  const out = [...parts]
  const lo = -(out[k] * size - min), hi = out[k + 1] * size - min
  const dd = Math.max(lo, Math.min(hi, d)) / size
  out[k] += dd
  out[k + 1] -= dd
  return out
}

export { shares as tableShares }

export function buildTable(t: TableSpec): FabricObject {
  const { w, h, cols, rows } = t
  const x0 = -w / 2, y0 = -h / 2
  const { xs, ys } = tableEdges(t)
  const parts: FabricObject[] = []
  if (t.fill) parts.push(new Rect({ left: 0, top: 0, width: w, height: h, fill: seeThrough(t.fill, t.fillAlpha), strokeWidth: 0, originX: 'center', originY: 'center' }))
  if (t.header) parts.push(new Rect({ left: 0, top: (ys[0] + ys[1]) / 2, width: w, height: ys[1] - ys[0], fill: seeThrough(t.headerFill, t.fillAlpha), strokeWidth: 0, originX: 'center', originY: 'center' }))
  let d = `M ${x0} ${y0} L ${x0 + w} ${y0} L ${x0 + w} ${y0 + h} L ${x0} ${y0 + h} Z`
  const merged = (r: number, c: number) => mergeOf(t, r * cols + c)
  // inner lines, broken where a merged cell spans them
  for (let c = 1; c < cols; c++) {
    let from: number | null = null
    for (let r = 0; r <= rows; r++) {
      const open = r < rows && !(merged(r, c - 1) && merged(r, c - 1) === merged(r, c))
      if (open && from === null) from = r
      if (!open && from !== null) { d += ` M ${xs[c]} ${ys[from]} L ${xs[c]} ${ys[r]}`; from = null }
    }
  }
  for (let r = 1; r < rows; r++) {
    let from: number | null = null
    for (let c = 0; c <= cols; c++) {
      const open = c < cols && !(merged(r - 1, c) && merged(r - 1, c) === merged(r, c))
      if (open && from === null) from = c
      if (!open && from !== null) { d += ` M ${xs[from]} ${ys[r]} L ${xs[c]} ${ys[r]}`; from = null }
    }
  }
  const grid = new Path(d, { stroke: t.stroke, strokeWidth: t.strokeWidth, fill: '', strokeUniform: true, strokeLineJoin: 'miter' })
  grid.set({ originX: 'center', originY: 'center', left: 0, top: 0 })
  parts.push(grid)
  t.cells.forEach((text, i) => {
    if (!text || isCovered(t, i)) return
    const b = cellBox(t, i)
    parts.push(new Textbox(text, {
      left: b.x, top: b.y, width: Math.max(10, b.w - 2 * PAD), originX: 'center', originY: 'center',
      fontSize: t.fontSize, fontFamily: 'sans-serif', fill: t.color, textAlign: 'center',
      fontWeight: t.header && i < cols ? 'bold' : 'normal',
    }))
  })
  const g = new Group(parts, { originX: 'center', originY: 'center' })
  ;(g as FabricObject & { table?: TableSpec }).table = { ...t, cells: [...t.cells], colW: shares(t.colW, cols), rowH: shares(t.rowH, rows), merges: (t.merges ?? []).map(m => ({ ...m })) }
  return g
}
