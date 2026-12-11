// «Отразить»: left ↔ right. Figures, pictures and lines turn over; texts and formulas taken along with them
// only move to the mirrored place and stay readable (a triangle's letters), also inside groups. Nothing but
// texts picked: then the letters themselves turn over. A table never does.
// The same file is in client-editor/src/slides and pair/client/src.
import { FabricText, Group, Point, type FabricObject } from 'fabric'

/** The editor's recipes: on the object itself in the editor, in `ed` on the pair board */
type Recipes = { formula?: unknown; rich?: unknown; table?: unknown }
const recipe = (o: FabricObject): Recipes => (o as { ed?: Recipes }).ed ?? (o as Recipes)

const isTable = (o: FabricObject) => !!recipe(o).table

/** Nothing but letters */
export function isWords(o: FabricObject): boolean {
  if (o instanceof FabricText || recipe(o).formula || recipe(o).rich) return true
  if (!(o instanceof Group) || isTable(o)) return false
  const inside = o.getObjects()
  return inside.length > 0 && inside.every(isWords)
}

/** A group with something inside to keep readable: its parts are mirrored one by one */
export function isMixed(o: FabricObject): boolean {
  return o instanceof Group && !isTable(o) && !isWords(o) && o.getObjects().some((c) => isWords(c) || isTable(c) || isMixed(c))
}

/** How far the middle of the letters is from the middle of their box, along the box */
function lettersOff(o: FabricObject): number {
  if (!(o instanceof FabricText)) return 0
  let w = 0
  for (let i = 0; i < o._textLines.length; i++) w = Math.max(w, o.getLineWidth(i))
  const room = Math.max(0, (o.width - w) / 2) * o.scaleX * (o.flipX ? -1 : 1)
  return o.textAlign.startsWith('center') || o.textAlign === 'justify-center' ? 0 : o.textAlign.endsWith('right') ? room : -room
}

/** Mirrors one object about the line x = cx of the plane it lies in (the slide, or its group) */
function mirrorOne(o: FabricObject, cx: number, letters: boolean) {
  const c = o.getRelativeCenterPoint()
  const a = (o.angle * Math.PI) / 180
  const still = isTable(o) || (isWords(o) && !letters)
  const mixed = isMixed(o)
  const off = still ? lettersOff(o) : 0
  // the middle of what is seen → its mirrored place, then back to the middle of the box
  const x = 2 * cx - (c.x + off * Math.cos(a)) - off * Math.cos(-a)
  const y = c.y + off * Math.sin(a) - off * Math.sin(-a)
  if (mixed) for (const k of (o as Group).getObjects()) mirrorOne(k, 0, false)
  else if (!still) o.set({ flipX: !o.flipX })
  if (mixed && o.clipPath) mirrorOne(o.clipPath as FabricObject, 0, true) // what the eraser took
  o.set({ angle: -o.angle, skewX: -o.skewX, dirty: true })
  o.setPositionByOrigin(new Point(x, y), 'center', 'center')
  if (mixed) (o as Group).triggerLayout()
  o.setCoords()
}

/** Mirrors objects of the slide together, about the vertical line through x = cx */
export function mirror(objs: FabricObject[], cx: number) {
  const letters = objs.every(isWords)
  for (const o of objs) mirrorOne(o, cx, letters)
}
