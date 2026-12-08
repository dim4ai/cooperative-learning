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
}

export const DEFAULT_TABLE: TableSpec = {
  cols: 3, rows: 4, header: true, cells: Array(12).fill(''), w: 960, h: 400,
  fontSize: 32, stroke: '#334155', strokeWidth: 2, headerFill: '#e0e7ff', color: '#1a1a1a',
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

/** Cell i: center and size, relative to the table's center */
export function cellBox(t: TableSpec, i: number) {
  const { xs, ys } = tableEdges(t)
  const c = i % t.cols, r = Math.floor(i / t.cols)
  return { x: (xs[c] + xs[c + 1]) / 2, y: (ys[r] + ys[r + 1]) / 2, w: xs[c + 1] - xs[c], h: ys[r + 1] - ys[r] }
}

/** Index of the cell at a point relative to the table's center; -1 outside */
export function cellAt(t: TableSpec, x: number, y: number): number {
  const { xs, ys } = tableEdges(t)
  const c = xs.findIndex((e, k) => k < t.cols && x >= e && x < xs[k + 1])
  const r = ys.findIndex((e, k) => k < t.rows && y >= e && y < ys[k + 1])
  return c < 0 || r < 0 ? -1 : r * t.cols + c
}

/** New column/row count: texts stay in their row/column, kept columns/rows keep their size */
export function resizeTable(t: TableSpec, cols: number, rows: number): Partial<TableSpec> {
  const cells: string[] = []
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) cells.push(r < t.rows && c < t.cols ? t.cells[r * t.cols + c] ?? '' : '')
  const grow = (old: number[], n: number) => Array.from({ length: n }, (_, k) => old[k] ?? 1 / Math.max(1, old.length))
  return { cols, rows, cells, colW: grow(shares(t.colW, t.cols), cols), rowH: grow(shares(t.rowH, t.rows), rows) }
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
  if (t.header) parts.push(new Rect({ left: 0, top: (ys[0] + ys[1]) / 2, width: w, height: ys[1] - ys[0], fill: t.headerFill, strokeWidth: 0, originX: 'center', originY: 'center' }))
  let d = `M ${x0} ${y0} L ${x0 + w} ${y0} L ${x0 + w} ${y0 + h} L ${x0} ${y0 + h} Z`
  for (let c = 1; c < cols; c++) d += ` M ${xs[c]} ${y0} L ${xs[c]} ${y0 + h}`
  for (let r = 1; r < rows; r++) d += ` M ${x0} ${ys[r]} L ${x0 + w} ${ys[r]}`
  const grid = new Path(d, { stroke: t.stroke, strokeWidth: t.strokeWidth, fill: '', strokeUniform: true, strokeLineJoin: 'miter' })
  grid.set({ originX: 'center', originY: 'center', left: 0, top: 0 })
  parts.push(grid)
  t.cells.forEach((text, i) => {
    if (!text) return
    const b = cellBox(t, i)
    parts.push(new Textbox(text, {
      left: b.x, top: b.y, width: Math.max(10, b.w - 2 * PAD), originX: 'center', originY: 'center',
      fontSize: t.fontSize, fontFamily: 'sans-serif', fill: t.color, textAlign: 'center',
      fontWeight: t.header && i < cols ? 'bold' : 'normal',
    }))
  })
  const g = new Group(parts, { originX: 'center', originY: 'center' })
  ;(g as FabricObject & { table?: TableSpec }).table = { ...t, cells: [...t.cells], colW: shares(t.colW, cols), rowH: shares(t.rowH, rows) }
  return g
}
