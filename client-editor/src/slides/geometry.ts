// Drawing marks on figures: vertex letters, equal-angle arcs, equal-side ticks. Editor-only:
// the result is plain Textbox / Path objects, the lesson clients need nothing special.
import { Path, Point, Rect, Triangle, type FabricObject } from 'fabric'

type Obj = FabricObject & { mark?: { kind: string; w: number; h: number } }

const LINE_KINDS = ['line', 'segment', 'dashed', 'arrow']

/** Corners of a closed figure in slide coordinates, in drawing order; null if it isn't one */
export function figureVertices(o: FabricObject): Point[] | null {
  const m = o.calcTransformMatrix()
  let local: Point[]
  if (o.type === 'polygon' && !(o as Obj).mark) {
    const p = o as FabricObject & { points: { x: number; y: number }[]; pathOffset: Point }
    local = p.points.map(q => new Point(q.x - p.pathOffset.x, q.y - p.pathOffset.y))
  } else if (o instanceof Triangle) {
    const { width: w, height: h } = o
    local = [new Point(0, -h / 2), new Point(w / 2, h / 2), new Point(-w / 2, h / 2)]
  } else if (o instanceof Rect) {
    const { width: w, height: h } = o
    local = [new Point(-w / 2, -h / 2), new Point(w / 2, -h / 2), new Point(w / 2, h / 2), new Point(-w / 2, h / 2)]
  } else return null
  return local.length >= 3 ? local.map(p => p.transform(m)) : null
}

/** Sides of a figure, or the one segment of a drawn line */
export function segmentsOf(o: FabricObject): [Point, Point][] {
  const v = figureVertices(o)
  if (v) return v.map((p, i) => [p, v[(i + 1) % v.length]])
  const mk = (o as Obj).mark
  if (mk && LINE_KINDS.includes(mk.kind)) {
    const m = o.calcTransformMatrix()
    return [[new Point(-mk.w / 2, 0).transform(m), new Point(mk.w / 2, 0).transform(m)]]
  }
  return []
}

export function insidePolygon(p: Point, v: Point[]): boolean {
  let inside = false
  for (let i = 0, j = v.length - 1; i < v.length; j = i++) {
    if ((v[i].y > p.y) !== (v[j].y > p.y) && p.x < ((v[j].x - v[i].x) * (p.y - v[i].y)) / (v[j].y - v[i].y) + v[i].x) inside = !inside
  }
  return inside
}

export function distToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x, dy = b.y - a.y
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)))
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

const unit = (a: Point, b: Point) => { const l = Math.hypot(b.x - a.x, b.y - a.y) || 1; return new Point((b.x - a.x) / l, (b.y - a.y) / l) }

export interface MarkPaint { stroke: string; strokeWidth: number }

function pathObject(d: string, paint: MarkPaint, name: string): FabricObject {
  const o = new Path(d, { stroke: paint.stroke, strokeWidth: paint.strokeWidth, fill: '', strokeLineCap: 'round', strokeLineJoin: 'round', strokeUniform: true })
  ;(o as FabricObject & { name?: string }).name = name
  return o
}

/** n arcs (or a square for a single right angle) inside the figure's angle at vertex i */
export function angleMark(v: Point[], i: number, n: number, paint: MarkPaint): FabricObject {
  const V = v[i], P = v[(i + v.length - 1) % v.length], Q = v[(i + 1) % v.length]
  const u1 = unit(V, P), u2 = unit(V, Q)
  const R = Math.max(18, Math.min(40, 0.28 * Math.min(Math.hypot(P.x - V.x, P.y - V.y), Math.hypot(Q.x - V.x, Q.y - V.y))))
  let a1 = Math.atan2(u1.y, u1.x)
  let sweep = (Math.atan2(u2.y, u2.x) - a1 + 4 * Math.PI) % (2 * Math.PI)
  const mid = a1 + sweep / 2
  if (!insidePolygon(new Point(V.x + 4 * Math.cos(mid), V.y + 4 * Math.sin(mid)), v)) {
    a1 = Math.atan2(u2.y, u2.x)
    sweep = 2 * Math.PI - sweep
  }
  const deg = (sweep * 180) / Math.PI
  if (n === 1 && Math.abs(deg - 90) < 1.5) {
    const s = R * 0.65
    const A = new Point(V.x + u1.x * s, V.y + u1.y * s), B = new Point(V.x + u2.x * s, V.y + u2.y * s)
    return pathObject(`M ${A.x} ${A.y} L ${A.x + u2.x * s} ${A.y + u2.y * s} L ${B.x} ${B.y}`, paint, 'Прямой угол')
  }
  const gap = Math.max(6, paint.strokeWidth * 2)
  let d = ''
  for (let k = 0; k < n; k++) {
    const r = R + k * gap
    const sx = V.x + r * Math.cos(a1), sy = V.y + r * Math.sin(a1)
    const ex = V.x + r * Math.cos(a1 + sweep), ey = V.y + r * Math.sin(a1 + sweep)
    d += `M ${sx} ${sy} A ${r} ${r} 0 ${sweep > Math.PI ? 1 : 0} 1 ${ex} ${ey} `
  }
  return pathObject(d.trim(), paint, n === 1 ? 'Угол' : `Угол (${n} дуги)`)
}

/** n equality ticks across the middle of segment ab */
export function ticksMark(a: Point, b: Point, n: number, paint: MarkPaint): FabricObject {
  const u = unit(a, b), nx = -u.y, ny = u.x
  const size = 12 + paint.strokeWidth, gap = Math.max(8, paint.strokeWidth * 2.5)
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2
  let d = ''
  for (let k = 0; k < n; k++) {
    const off = (k - (n - 1) / 2) * gap
    const cx = mx + u.x * off, cy = my + u.y * off
    d += `M ${cx - nx * size} ${cy - ny * size} L ${cx + nx * size} ${cy + ny * size} `
  }
  return pathObject(d.trim(), paint, n === 1 ? 'Штрих' : `Штрихи (${n})`)
}

/** Where to put the letter of each vertex: outside, along the bisector of the outer angle */
export function labelPlaces(v: Point[], dist = 30): Point[] {
  return v.map((V, i) => {
    const u1 = unit(V, v[(i + v.length - 1) % v.length]), u2 = unit(V, v[(i + 1) % v.length])
    let dx = -(u1.x + u2.x), dy = -(u1.y + u2.y)
    if (Math.hypot(dx, dy) < 1e-3) { dx = -u1.y; dy = u1.x } // straight angle: perpendicular
    const l = Math.hypot(dx, dy)
    dx /= l; dy /= l
    if (insidePolygon(new Point(V.x + dx * 4, V.y + dy * 4), v)) { dx = -dx; dy = -dy }
    return new Point(V.x + dx * dist, V.y + dy * dist)
  })
}

/**
 * Order for lettering, as in textbooks: from the lower-left corner, clockwise on the screen
 * (triangle ABC: A lower left, B top, C lower right; parallelogram ABCD from the lower left).
 */
export function letteringOrder(v: Point[]): number[] {
  let area = 0
  for (let i = 0; i < v.length; i++) { const a = v[i], b = v[(i + 1) % v.length]; area += a.x * b.y - b.x * a.y }
  const idx = v.map((_, i) => i)
  const cw = area > 0 ? idx : idx.reverse() // y points down: positive area = clockwise on screen
  let start = 0
  for (let k = 1; k < cw.length; k++) {
    const p = v[cw[k]], s = v[cw[start]]
    if (p.y - p.x > s.y - s.x + 1e-6) start = k
  }
  return [...cw.slice(start), ...cw.slice(0, start)]
}
