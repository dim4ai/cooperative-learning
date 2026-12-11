// The eraser: what is rubbed out is a hole in the object itself (an inverted mask in the object's own
// coordinates, as in the lesson editor), so it moves, turns and stretches with the object.
import { Group, Path, util, type FabricObject, type TMat2D } from 'fabric'

/** The eraser's strokes in an object's mask */
function holesOf(o: FabricObject): Path[] {
  const mask = o.clipPath
  return mask instanceof Group && mask.inverted ? (mask.getObjects().filter((p) => p instanceof Path) as Path[]) : []
}

function copy(p: Path): Path {
  return new Path(p.path, {
    stroke: '#000', fill: '', strokeWidth: p.strokeWidth, strokeLineCap: p.strokeLineCap, strokeLineJoin: p.strokeLineJoin, strokeMiterLimit: p.strokeMiterLimit,
  })
}

/** Cuts strokes, each with its matrix on the board, out of an object */
function cut(o: FabricObject, strokes: { path: Path; m: TMat2D }[]) {
  const inv = util.invertTransform(o.calcTransformMatrix())
  const fresh = strokes.map(({ path, m }) => {
    const p = copy(path)
    util.applyTransformToObject(p, util.multiplyTransformMatrices(inv, m))
    return p
  })
  const had = holesOf(o)
  const old = had.length ? ((o.clipPath as Group).removeAll() as Path[]) : []
  o.clipPath = new Group([...old, ...fresh], { inverted: true })
  o.set('dirty', true)
}

/** How much of the object is seen: the sum of its pixels' opacity, at a small size */
function ink(o: FabricObject): number {
  const { width, height } = o.getBoundingRect()
  const cv = o.toCanvasElement({ multiplier: Math.min(1, 400 / Math.max(width, height, 1)), enableRetinaScaling: false })
  const { data } = cv.getContext('2d')!.getImageData(0, 0, cv.width, cv.height)
  let sum = 0
  for (let i = 3; i < data.length; i += 4) sum += data[i]
  return sum
}

/** Rubs a stroke (an object of the board) out of an object. 'gone' — nothing of the object is left */
export function rub(o: FabricObject, stroke: Path): 'missed' | 'cut' | 'gone' {
  const a = o.getBoundingRect()
  const b = stroke.getBoundingRect()
  if (a.left > b.left + b.width || b.left > a.left + a.width || a.top > b.top + b.height || b.top > a.top + a.height) return 'missed'
  const visible = o.visible
  o.visible = true // the slide may have been turned meanwhile
  try {
    const before = ink(o)
    const m = o.calcTransformMatrix()
    const had = holesOf(o).map((path) => ({ path, m: util.multiplyTransformMatrices(m, path.calcTransformMatrix()) }))
    cut(o, [{ path: stroke, m: stroke.calcTransformMatrix() }])
    const after = ink(o)
    if (after >= before * 0.998) {
      o.clipPath = undefined
      if (had.length) cut(o, had)
      o.set('dirty', true)
      return 'missed'
    }
    if (after > before * 0.2) return 'cut'
    const cutOut = o.clipPath
    o.clipPath = undefined
    o.set('dirty', true)
    const whole = ink(o)
    o.clipPath = cutOut
    o.set('dirty', true)
    return after < whole * 0.01 ? 'gone' : 'cut'
  } finally {
    o.visible = visible
  }
}

/** A group taken apart: what was rubbed out of it as a whole stays rubbed out of its parts */
export function handDown(g: Group): (parts: FabricObject[]) => void {
  const m = g.calcTransformMatrix()
  const strokes = holesOf(g).map((path) => ({ path, m: util.multiplyTransformMatrices(m, path.calcTransformMatrix()) }))
  return (parts) => {
    if (strokes.length) for (const o of parts) cut(o, strokes)
  }
}
