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
}

export const DEFAULT_TABLE: TableSpec = {
  cols: 3, rows: 4, header: true, cells: Array(12).fill(''), w: 960, h: 400,
  fontSize: 32, stroke: '#334155', strokeWidth: 2, headerFill: '#e0e7ff', color: '#1a1a1a',
}

export const MAX_COLS = 12
export const MAX_ROWS = 20
const PAD = 8

/** Cell i: center and size, relative to the table's center */
export function cellBox(t: TableSpec, i: number) {
  const cw = t.w / t.cols, ch = t.h / t.rows
  const c = i % t.cols, r = Math.floor(i / t.cols)
  return { x: -t.w / 2 + (c + 0.5) * cw, y: -t.h / 2 + (r + 0.5) * ch, w: cw, h: ch }
}

/** Index of the cell at a point relative to the table's center; -1 outside */
export function cellAt(t: TableSpec, x: number, y: number): number {
  const c = Math.floor((x + t.w / 2) / (t.w / t.cols)), r = Math.floor((y + t.h / 2) / (t.h / t.rows))
  return c < 0 || r < 0 || c >= t.cols || r >= t.rows ? -1 : r * t.cols + c
}

/** Same texts in the same row/column after the size changes */
export function resizeCells(t: TableSpec, cols: number, rows: number): string[] {
  const out: string[] = []
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out.push(r < t.rows && c < t.cols ? t.cells[r * t.cols + c] ?? '' : '')
  return out
}

export function buildTable(t: TableSpec): FabricObject {
  const { w, h, cols, rows } = t
  const x0 = -w / 2, y0 = -h / 2, cw = w / cols, ch = h / rows
  const parts: FabricObject[] = []
  if (t.header) parts.push(new Rect({ left: 0, top: y0 + ch / 2, width: w, height: ch, fill: t.headerFill, strokeWidth: 0, originX: 'center', originY: 'center' }))
  let d = `M ${x0} ${y0} L ${x0 + w} ${y0} L ${x0 + w} ${y0 + h} L ${x0} ${y0 + h} Z`
  for (let c = 1; c < cols; c++) d += ` M ${x0 + c * cw} ${y0} L ${x0 + c * cw} ${y0 + h}`
  for (let r = 1; r < rows; r++) d += ` M ${x0} ${y0 + r * ch} L ${x0 + w} ${y0 + r * ch}`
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
  ;(g as FabricObject & { table?: TableSpec }).table = { ...t, cells: [...t.cells] }
  return g
}
