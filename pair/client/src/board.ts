// The shared board. Every object carries an `id`; local changes go out as small
// ops (add / mod / del / order), remote ops are applied without echoing back.
// Undo/redo works on my own changes: each step remembers the state before and after.

import {
  ActiveSelection,
  Canvas,
  Ellipse,
  FabricImage,
  FabricObject,
  FabricText,
  Group,
  IText,
  Point,
  Polygon,
  Polyline,
  Path,
  PencilBrush,
  Rect,
  util,
  type TPointerEventInfo,
} from 'fabric'
import { MARKS, markFromDrag, type MarkKind } from './marks'
import { SHAPES, buildShape, dragBox, type ShapeKind } from './shapes'
import { DEFAULT_SHEET, drawPaper, pageBox, pagesOf, renderPaper, validSheet, type Sheet } from './paper'
import { handDown, rub } from './erase'
import { isMixed, mirror } from './mirror'
import { slidesOf, validLesson, type Lesson } from './stages'
import { makePdf, type PdfPage } from './pdfwrite'
import { applyCrop, cropFrame, isCropped, uncrop } from './crop'

// slide: the lesson slide it is on; fromLesson: came with the lesson file (the student leaves it alone, unless drag);
// secret: the teacher shows it to the student with a click ('hidden' → 'open'); ed: the lesson editor's own fields, to save
FabricObject.customProperties = ['id', 'locked', 'layer', 'slide', 'fromLesson', 'drag', 'secret', 'ed']

export type Tool =
  | 'select'
  | 'lock'
  | 'reveal'
  | 'hand'
  | 'pointer'
  | 'pen'
  | 'marker'
  | 'eraser'
  | 'broom'
  | 'text'
  | 'polygon'
  | 'pipette'
  | MarkKind
  | ShapeKind

export type Op =
  | { op: 'add'; obj: any }
  | { op: 'mod'; obj: any }
  | { op: 'del'; id: string }
  | { op: 'order'; ids: string[] }
  | { op: 'sheet'; sheet: Sheet }
  | { op: 'bookmarks'; list: Bookmark[] }
  | { op: 'layers'; list: Layer[] }
  /** a lesson with slides opened (null: an ordinary board again); switching its slide */
  | { op: 'lesson'; lesson: Lesson | null }
  | { op: 'slide'; id: string }
  | { op: 'free'; on: boolean }
  | { op: 'sync'; objs: any[]; sheet?: Sheet; bookmarks?: Bookmark[]; layers?: Layer[]; lesson?: Lesson | null }

/**
 * A layer: a named part of the board that sets what is above what (as in the lesson editor).
 * The eraser cuts only inside its own layer. Shared: name, order, locked, hidden from the student.
 */
export interface Layer {
  id: string
  name: string
  locked?: boolean
  studentHidden?: boolean
  /** the student may move what came with the lesson and lies in it (✋ in the lesson editor) */
  studentDraggable?: boolean
  /** in a lesson every slide has its own layers */
  slide?: string
}

export const BASE_LAYER = 'L1'


/** A remembered place on the board: what was in the middle of the screen, and the zoom */
export type Bookmark = { id: string; name: string; x: number; y: number; z: number; slide?: string }

export interface TextStyle {
  fontSize: number
  fontWeight: 'normal' | 'bold'
  fontStyle: 'normal' | 'italic'
  underline: boolean
  fontFamily: string
}

type Obj = FabricObject & {
  id?: string
  locked?: boolean
  layer?: string
  slide?: string
  fromLesson?: boolean
  drag?: boolean
  secret?: 'hidden' | 'open'
  _pending?: boolean
}
type State = Record<string, any>
type Change = { id: string; before: State | null; after: State | null }
/** one undo step; `lesson`: it opened a file, in place of the lesson (or the board) there was */
type Step = Change[] & { lesson?: { before: Lesson | null; after: Lesson | null } }

const NOT_SYNCED_ON_MOD = ['type', 'version', 'src', 'path', 'objects', 'filters', 'crossOrigin', 'points', 'layoutManager', 'clipPath']
const DRAWING = new Set<Tool>(['pen', 'marker', 'eraser'])
export const isMark = (t: string): t is MarkKind => t in MARKS
export const isShape = (t: string): t is ShapeKind => t in SHAPES

export function newId() {
  const a = crypto.getRandomValues(new Uint8Array(9))
  return Array.from(a, (b) => (b % 36).toString(36)).join('')
}

export function throttle<A extends unknown[]>(fn: (...a: A) => void, ms: number) {
  let last = 0
  let timer = 0
  let lastArgs: A
  return (...a: A) => {
    lastArgs = a
    const wait = last + ms - Date.now()
    if (wait <= 0) {
      last = Date.now()
      fn(...a)
    } else if (!timer) {
      timer = window.setTimeout(() => {
        timer = 0
        last = Date.now()
        fn(...lastArgs)
      }, wait)
    }
  }
}

export class Board {
  readonly canvas: Canvas
  tool: Tool = 'pen'
  color = '#1f2937'
  width = 3
  fill = '' // '' = no fill
  sheet: Sheet = { ...DEFAULT_SHEET }
  text: TextStyle = { fontSize: 28, fontWeight: 'normal', fontStyle: 'normal', underline: false, fontFamily: 'Inter, system-ui, sans-serif' }
  /** the teacher has locked the board: only looking around and pointing */
  readOnly = false

  /** called for every local change that the other side must see */
  onOp: (op: Op) => void = () => {}
  onViewport: () => void = () => {}
  onCursor: (x: number, y: number) => void = () => {}
  onLaser: (x: number, y: number, start: boolean) => void = () => {}
  onToolChange: (t: Tool) => void = () => {}
  onSelection: () => void = () => {}
  onHistory: () => void = () => {}
  onPipette: (color: string) => void = () => {}
  /** a text uses a font that may not be loaded yet */
  onFont: (t: IText) => void = () => {}
  onBookmarks: () => void = () => {}
  onCrop: () => void = () => {}

  bookmarks: Bookmark[] = []
  layers: Layer[] = [{ id: BASE_LAYER, name: 'Слой 1' }]
  activeLayer = BASE_LAYER
  /** every layer this board has had, by id: undo may bring back objects of a layer a file replaced */
  private seenLayers = new Map<string, Layer>()
  /** set by the page: the teacher sees layers hidden from the student (dimmed) */
  isTeacher = false
  onLayers: () => void = () => {}
  /** the lesson opened on the board; every object then belongs to one of its slides, and one slide shows at a time */
  lesson: Lesson | null = null
  onLesson: () => void = () => {}
  /** where each slide was left: the middle of the screen */
  private views = new Map<string, { x: number; y: number }>()
  /** the sheet there was before the lesson */
  private freeSheet: Sheet | null = null
  /** the slide the pen went down on: what it draws stays there, even if the slide changes meanwhile */
  private pressSlide: string | null = null
  /** a short message for the person at this screen, without stopping them */
  onNotice: (text: string) => void = () => {}
  onSheet: () => void = () => {}
  cropping: { img: FabricImage; frame: Obj } | null = null

  private applying = false
  private draft: Obj | null = null
  private origin: Point | null = null
  private panning: { x: number; y: number } | null = null
  private erasing = false
  private lasering = false
  private spaceHand = false
  private poly: { x: number; y: number }[] = []
  private beforePipette: Tool = 'pen'
  private known = new Map<string, State>() // last settled state of each object, for undo
  private undoStack: Step[] = []
  private redoStack: Step[] = []
  private batch: Change[] | null = null
  private clip: State[] = []

  constructor(
    el: HTMLCanvasElement,
    private wrap: HTMLElement,
    private paperEl: HTMLCanvasElement,
  ) {
    const canvas = new Canvas(el, {
      preserveObjectStacking: true,
      selectionColor: 'rgba(37, 99, 235, 0.08)',
      selectionBorderColor: '#2563eb',
      fireRightClick: false,
    })
    this.canvas = canvas
    const plain = canvas._renderObjects.bind(canvas)
    canvas._renderObjects = (ctx: CanvasRenderingContext2D, objects: FabricObject[]) => this.renderLayers(ctx, objects, plain)
    this.resize()
    window.addEventListener('resize', () => this.resize())

    canvas.on('object:added', ({ target }) => {
      const o = target as Obj
      o.id ??= newId()
      if (!this.applying && !o._pending) {
        if (this.lesson) o.slide ??= this.pressSlide ?? this.lesson.slide
        o.layer ??= this.targetLayer(o.slide)
        canvas.moveObjectTo(o, this.layerTopIndex(o.layer, o))
      }
      this.interactivity(o)
      if (this.applying || o._pending) return
      const state = this.serialize(o)
      this.known.set(o.id, state)
      this.record({ id: o.id, before: null, after: state })
      this.onOp({ op: 'add', obj: state })
    })
    // the eraser's stroke isn't a thing on the board: it makes holes in what it passed over (erase.ts)
    canvas.on('before:path:created', ({ path }) => {
      if (this.tool === 'eraser') (path as Obj)._pending = true
      else (path as Obj).layer = this.targetLayer(this.pressSlide ?? undefined)
    })
    canvas.on('path:created', ({ path }) => {
      if (!(path as Obj)._pending) return
      canvas.remove(path)
      this.erase(path as Path)
    })
    canvas.on('object:removed', ({ target }) => {
      const o = target as Obj
      if (this.applying || o._pending || !o.id) return
      this.record({ id: o.id, before: this.known.get(o.id) ?? this.serialize(o), after: null })
      this.known.delete(o.id)
      this.onOp({ op: 'del', id: o.id })
    })
    canvas.on('object:modified', ({ target }) => this.commit(target))
    const live = throttle((t: FabricObject) => this.sendLive(t), 80)
    canvas.on('object:moving', ({ target }) => live(target))
    canvas.on('object:scaling', ({ target }) => live(target))
    canvas.on('object:rotating', ({ target }) => live(target))
    canvas.on('text:changed', ({ target }) => live(target))
    canvas.on('text:editing:exited', ({ target }) => {
      const t = target as IText & Obj
      if (!t.text.trim()) return void canvas.remove(t)
      // a text typed right after it was placed is one step: "add" with the final text
      const last = this.undoStack.at(-1)
      if (last?.length === 1 && last[0].id === t.id && last[0].before === null) {
        const state = this.serialize(t)
        last[0].after = state
        this.known.set(t.id!, state)
        this.onOp({ op: 'mod', obj: state })
      } else this.commit(t)
    })
    const picked = () => {
      const a = canvas.getActiveObject()
      // the student's selection with the lesson's cards in it only moves
      if (a instanceof ActiveSelection && this.theirsSelected) a.set({ hasControls: false, lockScalingX: true, lockScalingY: true, lockRotation: true })
      this.onSelection()
    }
    canvas.on('selection:created', picked)
    canvas.on('selection:updated', picked)
    canvas.on('selection:cleared', () => this.onSelection())

    // before Fabric's own work, and after all of it: a stroke is made in between
    canvas.on('mouse:down:before', () => (this.pressSlide = this.lesson?.slide ?? null))
    canvas.on('mouse:down', (e) => this.down(e))
    canvas.on('mouse:move', (e) => this.move(e))
    canvas.on('mouse:up', (e) => {
      this.up()
      this.pickPinned(e)
      this.pressSlide = null
    })
    canvas.on('mouse:dblclick', () => {
      if (this.tool === 'polygon') this.finishPolygon()
    })
    canvas.on('mouse:wheel', (e) => this.wheel(e))
    canvas.on('after:render', ({ ctx }) => this.drawLockMarks(ctx))

    const cursor = throttle((x: number, y: number) => this.onCursor(x, y), 50)
    canvas.on('mouse:move', (e) => {
      const p = canvas.getScenePoint(e.e)
      cursor(p.x, p.y)
    })

    window.addEventListener('keydown', (e) => this.key(e, true))
    window.addEventListener('keyup', (e) => this.key(e, false))
    this.setTool('pen')
    this.updateView()
  }

  // ---------- tools ----------

  setTool(t: Tool) {
    if (this.readOnly && t !== 'hand' && t !== 'pointer') t = 'hand'
    if (t === 'pipette' && this.tool !== 'pipette') this.beforePipette = this.tool
    if (t !== 'polygon') this.cancelPolygon()
    if (this.cropping) this.finishCrop(false)
    this.tool = t
    const c = this.canvas
    if (t !== 'select') c.discardActiveObject()
    c.isDrawingMode = DRAWING.has(t)
    if (c.isDrawingMode) {
      const brush = new PencilBrush(c)
      if (t === 'eraser') {
        brush.color = 'rgba(148, 163, 184, 0.55)' // preview only; the finished stroke makes holes (see erase)
        brush.width = Math.max(16, this.width * 5)
      } else {
        brush.color = t === 'marker' ? this.markerColor() : this.color
        brush.width = t === 'marker' ? this.width * 5 : this.width
      }
      c.freeDrawingBrush = brush
    }
    c.selection = t === 'select'
    c.defaultCursor =
      t === 'hand' ? 'grab' : t === 'select' ? 'default' : t === 'text' ? 'text' : t === 'pointer' ? POINTER_CURSOR : 'crosshair'
    c.hoverCursor = t === 'select' ? 'move' : t === 'broom' || t === 'lock' || t === 'reveal' ? 'pointer' : c.defaultCursor
    c.forEachObject((o) => this.interactivity(o))
    c.requestRenderAll()
    this.onToolChange(t)
  }

  setReadOnly(on: boolean) {
    this.readOnly = on
    if (on) {
      this.canvas.discardActiveObject()
      if (this.tool !== 'pointer') this.setTool('hand')
    }
  }

  setColor(color: string) {
    this.color = color
    this.restyle((o) => {
      if (o instanceof IText) o.set({ fill: color })
      else if (o instanceof FabricImage || o instanceof Group) return false
      else {
        if (o.fill && o.fill === o.stroke) o.set({ fill: color }) // filled dots of a segment follow the line
        o.set({ stroke: color })
      }
    })
    if (this.tool !== 'pipette') this.setTool(this.tool)
  }

  setWidth(w: number) {
    this.width = w
    this.restyle((o) => {
      if (o instanceof IText || o instanceof FabricImage || o instanceof Group) return false
      o.set({ strokeWidth: w })
    })
    this.setTool(this.tool)
  }

  setFill(fill: string) {
    this.fill = fill
    this.restyle((o) => {
      if (!(o instanceof Rect || o instanceof Ellipse || o instanceof Polygon)) return false
      o.set({ fill: fill || 'transparent' })
    })
  }

  setTextStyle(s: Partial<TextStyle>) {
    Object.assign(this.text, s)
    this.restyle((o) => {
      if (!(o instanceof IText)) return false
      o.set(s)
      o.initDimensions()
      o.setCoords()
      this.onFont(o)
    })
  }

  /** Applies a change to the selected objects; the callback returns false to skip one. */
  private restyle(fn: (o: FabricObject) => void | false) {
    const sel = this.canvas.getActiveObjects()
    if (!sel.length) return
    const changed = sel.filter((o) => !this.fixed(o) && fn(o) !== false)
    if (!changed.length) return
    this.canvas.requestRenderAll()
    this.commit(...changed)
  }

  private markerColor() {
    const n = parseInt(this.color.slice(1), 16)
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, 0.35)`
  }

  private interactivity(o: FabricObject) {
    const L = this.layerOf(o as Obj)
    const hidden = !this.shown(o as Obj)
    o.visible = !hidden
    // eraser strokes are holes, not things: they can't be picked, moved or swept away
    if (isCut(o)) {
      o.selectable = false
      o.evented = false
      return
    }
    const layerLocked = hidden || !!L?.locked
    if (this.tool === 'lock') {
      o.selectable = false
      o.evented = !layerLocked
      return
    }
    if (this.tool === 'reveal') {
      o.selectable = false
      o.evented = !hidden && this.secretive(o as Obj)
      return
    }
    // what came with the lesson: the student moves only what is marked so (✋ in the lesson editor)
    if (this.theirs(o as Obj)) {
      const drag = this.draggable(o as Obj) && !(o as Obj).locked && !hidden && this.tool === 'select'
      o.selectable = o.evented = drag
      o.hoverCursor = drag ? 'grab' : null
      o.set({ lockMovementX: !drag, lockMovementY: !drag, lockScalingX: true, lockScalingY: true, lockRotation: true, hasControls: false })
      if (o instanceof IText) o.editable = false
      return
    }
    const pinned = !!(o as Obj).locked
    const free = !pinned && !layerLocked
    // pinned (as in Miro): a click picks it (pickPinned) to see, copy or unpin it; it doesn't move, change
    // or go away, and a drag over it draws a selection frame, which leaves it out
    o.selectable = free && this.tool === 'select'
    o.evented = (free && this.tool === 'broom') || (!layerLocked && this.tool === 'select')
    o.hoverCursor = pinned ? 'pointer' : null
    o.set({
      lockMovementX: pinned,
      lockMovementY: pinned,
      lockScalingX: pinned,
      lockScalingY: pinned,
      lockRotation: pinned,
      hasControls: !pinned,
      borderDashArray: pinned ? [6, 4] : null,
      borderColor: pinned ? '#dc2626' : FabricObject.ownDefaults.borderColor,
    })
    if (o instanceof IText) o.editable = !pinned
  }

  /** Does the object show on my screen now */
  private shown(o: Obj) {
    if (this.lesson && !o._pending && o.slide !== this.lesson.slide) return false
    return this.isTeacher || !this.concealed(o)
  }

  /** Hidden from the student: by itself or with its layer (and not opened since) */
  concealed(o: Obj) {
    return o.secret ? o.secret === 'hidden' : !!this.layerOf(o)?.studentHidden
  }

  /** Is, or was, hidden from the student */
  private secretive(o: Obj) {
    return !!o.secret || !!this.layerOf(o)?.studentHidden
  }

  /** May the student move it: what is drawn during the lesson — unless forbidden, what came with it — if allowed */
  draggable(o: Obj) {
    return o.fromLesson ? (o.drag ?? !!this.layerOf(o)?.studentDraggable) : true
  }

  /** Can't be moved: pinned by itself or with its layer */
  pinnedDown(o: Obj) {
    return !!o.locked || !!this.layerOf(o)?.locked
  }

  /** Came with the lesson, and I am the student: not mine to change */
  private theirs(o: FabricObject) {
    return !this.isTeacher && !!(o as Obj).fromLesson
  }

  private fixed(o: FabricObject) {
    return !!(o as Obj).locked || this.theirs(o)
  }

  get theirsSelected() {
    return this.canvas.getActiveObjects().some((o) => this.theirs(o))
  }

  /** Shows a hidden object to the student, or hides it again */
  private toggleSecret(o: Obj) {
    if (!this.isTeacher || !this.secretive(o)) return
    o.secret = this.concealed(o) ? 'open' : 'hidden'
    this.commit(o)
    this.canvas.requestRenderAll()
    this.onNotice(o.secret === 'open' ? 'Открыто: ученик это видит' : 'Снова скрыто от ученика')
  }

  // ---------- the lesson's slides ----------

  /** Starts a lesson on the board, or ends it (null) */
  private setLesson(lesson: Lesson | null) {
    const was = this.lesson
    this.letGo()
    this.lesson = lesson
    this.views.clear()
    if (!was && lesson) this.freeSheet = this.sheet
    this.onLesson() // the bar and the notes take their room on the screen first
    if (lesson) this.showSlide()
    else {
      if (was && this.freeSheet) this.setSheet(this.freeSheet, false)
      this.canvas.forEachObject((o) => this.interactivity(o))
      this.canvas.requestRenderAll()
    }
    this.onHistory()
  }

  /** Finishes whatever is being done with the mouse or the keyboard */
  private letGo() {
    if (this.cropping) this.finishCrop(false)
    this.cancelPolygon()
    if (this.canvas._currentTransform) this.canvas.endCurrentTransform()
    this.canvas.discardActiveObject()
  }

  /** The current slide: its ruling, its objects */
  private showSlide() {
    const cur = slidesOf(this.lesson).find((s) => s.id === this.lesson!.slide)
    if (cur) this.setSheet(cur.sheet, false)
    this.pickLayer()
    this.canvas.forEachObject((o) => this.interactivity(o))
    this.canvas.requestRenderAll()
    this.onLayers()
  }

  /** Turns to a slide: at the same zoom, where it was left (a new one: from its top) */
  goSlide(id: string, send = true) {
    const L = this.lesson
    if (!L || L.slide === id || !slidesOf(L).some((s) => s.id === id)) return
    this.letGo()
    const c = this.viewCenter()
    this.views.set(L.slide, { x: c.x, y: c.y })
    L.slide = id
    if (send) this.onOp({ op: 'slide', id })
    this.showSlide()
    const at = this.views.get(id)
    if (at) this.lookAt(at.x, at.y, this.canvas.getZoom())
    else this.slideTop(this.canvas.getZoom())
    this.onLesson()
    this.onHistory()
    this.onSelection()
  }

  /** May the student turn the slides too */
  setFree(on: boolean, send = true) {
    if (!this.lesson) return
    this.lesson.free = on
    if (send) this.onOp({ op: 'free', on })
    this.onLesson()
  }

  /** The zoom at which a whole slide is on the screen */
  fitZoom() {
    const { w, h } = this.slideBox()
    return clampZoom(Math.min((this.canvas.width - 24) / w, (this.canvas.height - 24) / h))
  }

  private slideBox() {
    const k = this.lesson?.scale ?? 1
    return { w: 1600 * k, h: 900 * k }
  }

  /** The slide at the top of the screen, in the middle of its width */
  slideTop(zoom: number) {
    const c = this.canvas
    const { w } = this.slideBox()
    const x = w * zoom > c.width ? (c.width / 2 - 12) / zoom : w / 2
    this.lookAt(x, (c.height / 2 - 12) / zoom, zoom)
  }

  /** Runs fn (at once, nothing waited for) as if another slide were on */
  private asSlide<T>(id: string | null, fn: () => T): T {
    const L = this.lesson
    if (!L || !id || id === L.slide) return fn()
    const cur = L.slide
    const sheet = this.sheet
    const see = () => this.canvas.forEachObject((o) => (o.visible = this.shown(o as Obj)))
    L.slide = id
    this.sheet = validSheet({ ...sheet, ...slidesOf(L).find((s) => s.id === id)?.sheet })
    see()
    try {
      return fn()
    } finally {
      L.slide = cur
      this.sheet = sheet
      see()
    }
  }

  /** The lesson of the other side, on meeting (or meeting again) */
  private adoptLesson(theirs: Lesson, layers: Layer[]) {
    if (this.lesson?.id === theirs.id) {
      this.goSlide(theirs.slide, false)
      return this.setFree(theirs.free, false)
    }
    if (layers.length) {
      this.layers = layers
      this.activeLayer = ([...layers].reverse().find((l) => this.editable(l)) ?? layers.at(-1)!).id
    }
    this.setLesson(theirs)
    // what was drawn before: the teacher's goes onto the slide shown, the student's old board makes way
    const ids = new Set(slidesOf(theirs).map((s) => s.id))
    const old = (this.canvas.getObjects() as Obj[]).filter((o) => !o._pending && !ids.has(o.slide!))
    if (this.isTeacher) {
      for (const o of old) {
        o.slide = theirs.slide
        o.layer = this.activeLayer
        this.known.set(o.id!, this.serialize(o))
        this.onOp({ op: 'mod', obj: this.serialize(o) })
      }
    } else {
      this.applying = true
      this.canvas.remove(...old)
      this.applying = false
      for (const o of old) this.known.delete(o.id!)
    }
    this.undoStack = []
    this.redoStack = []
    this.layersChanged(false)
    this.slideTop(this.fitZoom())
    this.onHistory()
  }

  /** A click (not a drag) on a pinned object with the arrow picks it, alone */
  private pickPinned(e: { target?: FabricObject; isClick?: boolean; e: Event }) {
    const o = e.target as Obj | undefined
    if (this.tool !== 'select' || !e.isClick || !o?.locked || !o.evented || this.theirs(o) || (e.e as MouseEvent).shiftKey) return
    this.canvas.setActiveObject(o)
    this.canvas.requestRenderAll()
  }

  /** Is the selection one pinned object */
  get pinnedSelected() {
    return !!(this.canvas.getActiveObject() as Obj | undefined)?.locked
  }

  /** Unpins the selected object and leaves it selected */
  unpinSelection() {
    const o = this.canvas.getActiveObject() as Obj | undefined
    if (!o?.locked || !this.isTeacher) return
    o.locked = false
    this.interactivity(o)
    this.commit(o)
    this.canvas.requestRenderAll()
    this.onSelection()
  }

  // ---------- layers ----------

  /** The layers of the slide shown (of the board, without a lesson), bottom to top */
  layersHere(slide = this.lesson?.slide) {
    return this.layers.filter((l) => l.slide === slide)
  }

  /** The current layer is one of the slide's */
  private pickLayer() {
    const here = this.layersHere()
    if (here.some((l) => l.id === this.activeLayer)) return
    const l = [...here].reverse().find((x) => this.editable(x)) ?? here.at(-1)
    if (l) this.activeLayer = l.id
  }

  /** What is in a layer of the slide shown, top first */
  objectsIn(id: string): Obj[] {
    return (this.canvas.getObjects() as Obj[])
      .filter((o) => (o.layer ?? BASE_LAYER) === id && !o._pending && !isCut(o) && (!this.lesson || o.slide === this.lesson.slide))
      .reverse()
  }

  private layerOf(o: Obj) {
    return this.layers.find((l) => l.id === (o.layer ?? BASE_LAYER))
  }

  private layerOrder() {
    return new Map(this.layers.map((l, i) => [l.id, i]))
  }

  /** z-index of an object's layer; objects of a layer not known yet go on top */
  private rank(order: Map<string, number>, o: Obj) {
    return order.get(o.layer ?? BASE_LAYER) ?? this.layers.length
  }

  /** Canvas index right above the last object of the layer (`except`: the object being placed) */
  private layerTopIndex(layer: string, except?: FabricObject) {
    const order = this.layerOrder()
    const k = order.get(layer) ?? this.layers.length
    let at = 0
    this.canvas
      .getObjects()
      .filter((o) => o !== except)
      .forEach((o, i) => {
        if (this.rank(order, o as Obj) <= k) at = i + 1
      })
    return at
  }

  /** Objects sorted by layer again (stable inside a layer) */
  private resort() {
    const c = this.canvas
    const order = this.layerOrder()
    const sorted = c
      .getObjects()
      .map((o, i) => ({ o, i }))
      .sort((a, b) => this.rank(order, a.o as Obj) - this.rank(order, b.o as Obj) || a.i - b.i)
    sorted.forEach(({ o }, i) => c.moveObjectTo(o, i))
  }

  private editable(l: Layer) {
    return !l.locked && (this.isTeacher || !l.studentHidden)
  }

  /** The layer new objects go to: the active one if it can be drawn on, otherwise the top one that can */
  private targetLayer(slide = this.lesson?.slide) {
    const here = this.layersHere(slide)
    const act = here.find((l) => l.id === this.activeLayer)
    if (act && this.editable(act)) return act.id
    let t = [...here].reverse().find((l) => this.editable(l))
    if (!t) {
      t = this.freshLayer(slide)
      this.layers.push(t)
      this.layersChanged()
    }
    if (act) {
      const why = act.locked ? 'закреплён' : 'скрыт от ученика'
      this.onNotice(`Слой «${act.name}» ${why}, рисую в «${t.name}»`)
    }
    if (slide === this.lesson?.slide) this.activeLayer = t.id
    this.onLayers()
    return t.id
  }

  private freshLayer(slide = this.lesson?.slide): Layer {
    return { id: 'L' + newId(), name: `Слой ${this.layersHere(slide).length + 1}`, ...(slide ? { slide } : {}) }
  }

  private layersChanged(send = true) {
    this.pickLayer()
    this.resort()
    this.canvas.forEachObject((o) => this.interactivity(o))
    const sel = this.canvas.getActiveObjects()
    if (sel.some((o) => !o.selectable || !o.visible)) this.canvas.discardActiveObject()
    this.canvas.requestRenderAll()
    this.onLayers()
    if (send) this.onOp({ op: 'layers', list: this.layers })
  }

  setActiveLayer(id: string) {
    this.activeLayer = id
    this.onLayers()
  }

  addLayer() {
    const at = Math.max(0, this.layers.findIndex((l) => l.id === this.activeLayer)) + 1
    const fresh = this.freshLayer()
    this.layers.splice(at, 0, fresh)
    this.activeLayer = fresh.id
    this.layersChanged()
    return fresh
  }

  patchLayer(id: string, patch: Partial<Layer>) {
    this.layers = this.layers.map((l) => (l.id === id ? { ...l, ...patch } : l))
    this.layersChanged()
  }

  /** The layer next to one on the slide: dir +1 — above it, -1 — below */
  layerBeside(id: string, dir: 1 | -1): Layer | undefined {
    const here = this.layersHere()
    const i = here.findIndex((l) => l.id === id)
    return i < 0 ? undefined : here[i + dir]
  }

  /** dir +1: up (drawn above), -1: down */
  moveLayer(id: string, dir: 1 | -1) {
    const other = this.layerBeside(id, dir)
    if (!other) return
    const i = this.layers.findIndex((l) => l.id === id)
    const j = this.layers.indexOf(other)
    ;[this.layers[i], this.layers[j]] = [this.layers[j], this.layers[i]]
    this.layersChanged()
  }

  /** Deletes a layer with its objects (both come back with Ctrl+Z) */
  deleteLayer(id: string) {
    const L = this.layers.find((l) => l.id === id)
    if (!L || this.layersHere().length < 2) return
    const inside = this.canvas.getObjects().filter((o) => ((o as Obj).layer ?? BASE_LAYER) === id)
    this.canvas.discardActiveObject()
    this.seenLayers.set(id, L)
    this.tx(() => inside.length && this.canvas.remove(...inside))
    this.layers = this.layers.filter((l) => l.id !== id)
    this.layersChanged()
  }

  // what the list of layers sets: for one object, or for a whole layer (its objects' own settings follow)

  /** Applies a change to objects, shows and sends it */
  private retouch(objs: Obj[], fn: (o: Obj) => void) {
    objs.forEach(fn)
    this.commit(...objs)
    this.canvas.forEachObject((o) => this.interactivity(o))
    if (this.canvas.getActiveObjects().some((o) => !o.visible)) this.canvas.discardActiveObject()
    this.canvas.requestRenderAll()
    this.onSelection()
    this.onLayers()
  }

  setConcealed(o: Obj, on: boolean) {
    this.retouch([o], (x) => (x.secret = on ? 'hidden' : 'open'))
  }

  setDraggable(o: Obj, on: boolean) {
    this.retouch([o], (x) => {
      x.fromLesson = true
      x.drag = on
    })
  }

  setPinned(o: Obj, on: boolean) {
    const L = this.layerOf(o)
    if (!on && L?.locked) {
      // out of a pinned layer: the others stay pinned, each by itself
      const others = this.objectsIn(L.id).filter((x) => x !== o && !x.locked)
      this.retouch(others, (x) => (x.locked = true))
      this.patchLayer(L.id, { locked: false })
    }
    this.retouch([o], (x) => (x.locked = on))
  }

  layerConcealed(l: Layer) {
    const objs = this.objectsIn(l.id)
    return objs.length ? objs.every((o) => this.concealed(o)) : !!l.studentHidden
  }

  layerDraggable(l: Layer) {
    const objs = this.objectsIn(l.id)
    return objs.length ? objs.every((o) => this.draggable(o)) : !!l.studentDraggable
  }

  layerPinned(l: Layer) {
    const objs = this.objectsIn(l.id)
    return !!l.locked || (objs.length > 0 && objs.every((o) => o.locked))
  }

  setLayerConcealed(l: Layer, on: boolean) {
    this.patchLayer(l.id, { studentHidden: on })
    this.retouch(this.objectsIn(l.id).filter((o) => o.secret || this.concealed(o) !== on), (o) => (o.secret = on ? 'hidden' : 'open'))
  }

  setLayerDraggable(l: Layer, on: boolean) {
    this.patchLayer(l.id, { studentDraggable: on })
    this.retouch(this.objectsIn(l.id).filter((o) => this.draggable(o) !== on), (o) => {
      o.fromLesson = true
      o.drag = on
    })
  }

  setLayerPinned(l: Layer, on: boolean) {
    this.patchLayer(l.id, { locked: on })
    if (!on) this.retouch(this.objectsIn(l.id).filter((o) => o.locked), (o) => (o.locked = false))
  }

  /** Moves an object to the layer above or below, on top of what is there */
  shiftObject(o: Obj, dir: 1 | -1) {
    const to = this.layerBeside(o.layer ?? BASE_LAYER, dir)
    if (!to) return
    this.canvas.discardActiveObject()
    o.layer = to.id
    this.canvas.moveObjectTo(o, this.layerTopIndex(to.id, o))
    this.retouch([o], () => {})
    this.onOp({ op: 'order', ids: this.ids() })
  }

  removeObject(o: Obj) {
    this.canvas.discardActiveObject()
    this.tx(() => this.canvas.remove(o))
    this.canvas.requestRenderAll()
  }

  /** Selects an object from the list, and shows it if it is off the screen */
  pickObject(o: Obj) {
    this.setTool('select')
    this.canvas.discardActiveObject()
    if (this.layerOf(o)?.locked) this.onNotice('Слой закреплён: чтобы двигать, снимите замок')
    else this.canvas.setActiveObject(o)
    const p = o.getCenterPoint()
    const s = this.sceneToScreen(p.x, p.y)
    if (s.x < 0 || s.y < 0 || s.x > this.canvas.width || s.y > this.canvas.height) this.lookAt(p.x, p.y, this.canvas.getZoom())
    this.canvas.requestRenderAll()
  }

  /** Moves the selected objects to the top of a layer */
  moveSelectionToLayer(id: string) {
    const objs = (this.canvas.getActiveObjects() as Obj[]).filter((o) => !this.theirs(o))
    if (!objs.length) return
    this.canvas.discardActiveObject()
    for (const o of objs) o.layer = id
    this.resort()
    this.commit(...objs)
    this.onOp({ op: 'order', ids: this.ids() })
    this.activeLayer = id
    this.canvas.forEachObject((o) => this.interactivity(o))
    if (objs.every((o) => o.selectable)) this.reselect(objs)
    this.canvas.requestRenderAll()
    this.onLayers()
  }

  /**
   * Draws the objects layer by layer. A layer with eraser strokes is drawn on its own
   * canvas first, so the strokes cut through that layer only and not the layers below.
   * The teacher sees what is hidden from the student dimmed.
   */
  private renderLayers(ctx: CanvasRenderingContext2D, objects: FabricObject[], whole: (ctx: CanvasRenderingContext2D, o: FabricObject[]) => void) {
    // an object still hidden from the student is pale on the teacher's screen
    const plain = (cx: CanvasRenderingContext2D, objs: FabricObject[]) => {
      const pale = (o: FabricObject) => !isCut(o) && this.concealed(o as Obj)
      if (!this.isTeacher || !objs.some(pale)) return whole(cx, objs)
      for (const o of objs) {
        const alpha = cx.globalAlpha
        if (pale(o)) cx.globalAlpha = alpha * 0.35
        whole(cx, [o])
        cx.globalAlpha = alpha
      }
    }
    const runs: { layer: string; objs: FabricObject[] }[] = []
    for (const o of objects) {
      const l = (o as Obj).layer ?? BASE_LAYER
      const last = runs.at(-1)
      if (last && last.layer === l) last.objs.push(o)
      else runs.push({ layer: l, objs: [o] })
    }
    runs.forEach((run, i) => {
      const cuts = i > 0 && run.objs.some((o) => isCut(o) && o.visible)
      if (!cuts) return plain(ctx, run.objs)
      const off = (this.offscreen ??= document.createElement('canvas'))
      if (off.width !== ctx.canvas.width || off.height !== ctx.canvas.height) {
        off.width = ctx.canvas.width
        off.height = ctx.canvas.height
      }
      const o2 = off.getContext('2d')!
      o2.setTransform(1, 0, 0, 1, 0, 0)
      o2.clearRect(0, 0, off.width, off.height)
      o2.setTransform(ctx.getTransform())
      plain(o2, run.objs)
      ctx.save()
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.globalAlpha = 1
      ctx.drawImage(off, 0, 0)
      ctx.restore()
    })
  }
  private offscreen: HTMLCanvasElement | undefined

  /** In the pin tool, outline every object: red — pinned, blue — free. */
  private drawLockMarks(ctx: CanvasRenderingContext2D) {
    if (this.tool !== 'lock' && this.tool !== 'reveal') return
    const v = this.canvas.viewportTransform
    ctx.save()
    ctx.transform(v[0], v[1], v[2], v[3], v[4], v[5])
    ctx.setLineDash([6 / v[0], 4 / v[0]])
    ctx.lineWidth = 1.5 / v[0]
    for (const o of this.canvas.getObjects() as Obj[]) {
      if (isCut(o) || !o.visible) continue
      if (this.tool === 'reveal') {
        if (!this.secretive(o)) continue
        ctx.strokeStyle = this.concealed(o) ? '#ea580c' : '#16a34a'
      } else ctx.strokeStyle = o.locked ? '#dc2626' : 'rgba(37, 99, 235, 0.35)'
      const pts = o.getCoords()
      ctx.beginPath()
      pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
      ctx.closePath()
      ctx.stroke()
    }
    ctx.restore()
  }

  // ---------- pointer ----------

  private shapeStyle() {
    return {
      stroke: this.color,
      strokeWidth: this.width,
      fill: this.fill || 'transparent',
      strokeUniform: true,
      strokeLineCap: 'round' as const,
      strokeLineJoin: 'round' as const,
    }
  }

  private down(e: TPointerEventInfo) {
    const c = this.canvas
    const ev = e.e as MouseEvent
    if (this.tool === 'hand' || this.spaceHand || ev.button === 1) {
      this.panning = { x: ev.clientX, y: ev.clientY }
      c.setCursor('grabbing')
      return
    }
    const p = c.getScenePoint(ev)
    switch (this.tool) {
      case 'pointer':
        this.lasering = true
        this.onLaser(p.x, p.y, true)
        return
      case 'broom':
        this.erasing = true
        if (e.target) c.remove(e.target)
        return
      case 'lock':
        if (e.target && this.isTeacher) this.toggleLock(e.target as Obj)
        return
      case 'reveal':
        if (e.target) this.toggleSecret(e.target as Obj)
        return
      case 'pipette':
        this.onPipette(this.colorAt(e.viewportPoint.x, e.viewportPoint.y))
        this.setTool(this.beforePipette)
        return
      case 'polygon':
        return this.polygonClick(p)
      case 'text': {
        if (e.target instanceof IText) return
        const t = new IText('', {
          left: p.x,
          top: p.y - this.text.fontSize / 2,
          originX: 'left',
          originY: 'top',
          fill: this.color,
          ...this.text,
        })
        c.add(t)
        this.setTool('select')
        c.setActiveObject(t)
        t.enterEditing()
        return
      }
    }
    if (isMark(this.tool) || isShape(this.tool)) {
      this.origin = p
      this.redraft(p, ev.shiftKey)
    }
  }

  /** Rebuilds the shape/mark being dragged, from the press point to p. */
  private redraft(p: Point, shift: boolean) {
    const c = this.canvas
    const o = this.origin!
    this.applying = true
    if (this.draft) c.remove(this.draft)
    let d: Obj
    if (isMark(this.tool)) {
      if (MARKS[this.tool].drag === 'line' && shift) p = snap15(o, p)
      d = markFromDrag(this.tool, o, p, { stroke: this.color, strokeWidth: this.width })
    } else d = buildShape(this.tool as ShapeKind, dragBox(this.tool as ShapeKind, o, p, shift), this.shapeStyle())
    d._pending = true
    this.draft = d
    c.add(d)
    d.selectable = d.evented = false
    this.applying = false
  }

  private move(e: TPointerEventInfo) {
    const c = this.canvas
    const ev = e.e as MouseEvent
    if (this.panning) {
      c.relativePan(new Point(ev.clientX - this.panning.x, ev.clientY - this.panning.y))
      this.panning = { x: ev.clientX, y: ev.clientY }
      this.updateView()
      return
    }
    if (this.lasering) {
      const p = c.getScenePoint(ev)
      this.onLaser(p.x, p.y, false)
      return
    }
    if (this.erasing && e.target) {
      c.remove(e.target)
      return
    }
    if (this.tool === 'polygon' && this.poly.length) return this.polygonPreview(c.getScenePoint(ev))
    if (!this.draft || !this.origin) return
    this.redraft(c.getScenePoint(ev), ev.shiftKey)
    c.requestRenderAll()
  }

  private up() {
    const c = this.canvas
    if (this.panning) {
      this.panning = null
      c.setCursor(this.tool === 'hand' || this.spaceHand ? 'grab' : c.defaultCursor)
      return
    }
    this.erasing = false
    this.lasering = false
    if (!this.origin) return
    const d = this.draft
    this.draft = null
    this.origin = null
    if (!d) return
    this.applying = true
    c.remove(d)
    this.applying = false
    const r = d.getBoundingRect()
    if (r.width < 4 && r.height < 4) return // a click, not a drag
    d._pending = false
    c.add(d)
  }

  // polygon by points: click — next corner; click on the first corner, double click or Enter — done; Esc — cancel
  private polygonClick(p: Point) {
    const first = this.poly[0]
    const near = first && Math.hypot(p.x - first.x, p.y - first.y) * this.canvas.getZoom() < 10
    if (near && this.poly.length >= 3) return this.finishPolygon()
    this.poly.push({ x: p.x, y: p.y })
    this.polygonPreview(p)
  }

  private polygonPreview(p: Point) {
    const c = this.canvas
    this.applying = true
    if (this.draft) c.remove(this.draft)
    const d = new Polyline([...this.poly, { x: p.x, y: p.y }], { ...this.shapeStyle(), fill: '' }) as Obj
    d._pending = true
    this.draft = d
    c.add(d)
    d.selectable = d.evented = false
    this.applying = false
    c.requestRenderAll()
  }

  private finishPolygon() {
    // a double click also lands two clicks on the same spot
    const pts = this.poly.filter((q, i, a) => !i || Math.hypot(q.x - a[i - 1].x, q.y - a[i - 1].y) > 2)
    this.cancelPolygon()
    if (pts.length >= 3) this.canvas.add(new Polygon(pts, this.shapeStyle()))
  }

  private cancelPolygon() {
    if (!this.poly.length) return
    this.poly = []
    if (this.draft) {
      this.applying = true
      this.canvas.remove(this.draft)
      this.applying = false
      this.draft = null
      this.canvas.requestRenderAll()
    }
  }

  private wheel(e: TPointerEventInfo<WheelEvent>) {
    const ev = e.e
    ev.preventDefault()
    const c = this.canvas
    if (ev.ctrlKey || ev.metaKey) {
      const zoom = Math.min(5, Math.max(0.2, c.getZoom() * 0.999 ** ev.deltaY))
      c.zoomToPoint(new Point(ev.offsetX, ev.offsetY), zoom)
    } else {
      // wheel: up and down; Shift + wheel: left and right (some browsers turn it into deltaX themselves)
      const u = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? c.getHeight() : 1
      const dx = ev.shiftKey ? ev.deltaX || ev.deltaY : ev.deltaX
      const dy = ev.shiftKey ? 0 : ev.deltaY
      c.relativePan(new Point(-dx * u, -dy * u))
    }
    this.updateView()
  }

  private key(e: KeyboardEvent, down: boolean) {
    const active = this.canvas.getActiveObject()
    const typing = (active instanceof IText && active.isEditing) || (e.target as HTMLElement).closest?.('input, textarea, select')
    if (typing) return
    if (e.code === 'Space') {
      e.preventDefault()
      if (this.spaceHand !== down) {
        this.spaceHand = down
        this.canvas.setCursor(down ? 'grab' : this.canvas.defaultCursor)
      }
      return
    }
    if (!down || this.readOnly) return
    const mod = e.ctrlKey || e.metaKey
    if ((e.key === 'Delete' || e.key === 'Backspace') && this.canvas.getActiveObjects().length) {
      e.preventDefault()
      this.deleteSelection()
    } else if (mod && e.code === 'KeyZ') {
      e.preventDefault()
      e.shiftKey ? this.redo() : this.undo()
    } else if (mod && e.code === 'KeyY') {
      e.preventDefault()
      this.redo()
    } else if (mod && e.code === 'KeyC' && this.canvas.getActiveObjects().length) {
      this.copy()
    } else if (mod && e.code === 'KeyD') {
      e.preventDefault()
      this.duplicate()
    } else if (mod && e.code === 'KeyA' && this.tool === 'select') {
      e.preventDefault()
      this.selectAll()
    } else if (e.key === 'Enter' && this.cropping) {
      this.finishCrop(true)
    } else if (e.key === 'Escape' && this.cropping) {
      this.finishCrop(false)
    } else if (e.key === 'Enter' && this.tool === 'polygon') {
      this.finishPolygon()
    } else if (e.key === 'Escape') {
      this.cancelPolygon()
      this.canvas.discardActiveObject()
      this.canvas.requestRenderAll()
    }
  }

  private colorAt(x: number, y: number) {
    const el = this.canvas.lowerCanvasEl
    const k = el.width / el.clientWidth
    const [r, g, b, a] = el.getContext('2d')!.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data
    if (a < 10) return '#ffffff'
    return '#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')
  }

  /** Rubs a stroke out of what is under it in the current layer; what is pinned, or came with the lesson (for the student), stays */
  private erase(stroke: Path) {
    const slide = this.pressSlide ?? undefined
    const layer = this.targetLayer(slide)
    const under = (this.canvas.getObjects() as Obj[]).filter(
      (o) => (o.layer ?? BASE_LAYER) === layer && (!this.lesson || o.slide === (slide ?? this.lesson.slide)) && !o._pending && !isCut(o) && !this.fixed(o),
    )
    this.tx(() => {
      for (const o of under) {
        const did = rub(o, stroke)
        if (did === 'gone') this.canvas.remove(o)
        else if (did === 'cut') this.commit(o)
      }
    })
    this.canvas.requestRenderAll()
  }

  // ---------- history ----------

  private record(c: Change) {
    if (this.batch) return void this.batch.push(c)
    this.undoStack.push([c])
    if (this.undoStack.length > 200) this.undoStack.shift()
    this.redoStack = []
    this.onHistory()
  }

  /** Several changes that undo as one step */
  private tx(fn: () => void) {
    const outer = !this.batch
    if (outer) this.batch = []
    try {
      fn()
    } finally {
      if (outer) {
        const b = squash(this.batch!)
        this.batch = null
        if (b.length) {
          this.undoStack.push(b)
          this.redoStack = []
          this.onHistory()
        }
      }
    }
  }

  /**
   * The step to undo or redo next. In a lesson: the last one on the slide shown (steps on other slides
   * wait there). A step that opened a file only goes when nothing done after it is left.
   */
  private next(stack: Step[]) {
    const top = stack.length - 1
    if (!this.lesson) return top
    const ids = new Set(slidesOf(this.lesson).map((s) => s.id))
    for (let i = top; i >= 0; i--) {
      const step = stack[i]
      const on = (step[0]?.after ?? step[0]?.before)?.slide
      if (step.lesson || !ids.has(on)) return i === top ? i : -1
      if (on === this.lesson.slide) return i
    }
    return -1
  }

  get canUndo() {
    return this.next(this.undoStack) >= 0
  }
  get canRedo() {
    return this.next(this.redoStack) >= 0
  }

  async undo() {
    const i = this.next(this.undoStack)
    if (i < 0) return
    const [step] = this.undoStack.splice(i, 1)
    this.canvas.discardActiveObject()
    if (step.lesson) this.backToLesson(step.lesson.before)
    // one change per object in a step (squash), so the order is free: forward keeps what was above what
    for (const ch of step) await this.put(ch.id, ch.before)
    this.reviveLayers(!!step.lesson)
    this.redoStack.push(step)
    this.onHistory()
  }

  async redo() {
    const i = this.next(this.redoStack)
    if (i < 0) return
    const [step] = this.redoStack.splice(i, 1)
    this.canvas.discardActiveObject()
    if (step.lesson) this.backToLesson(step.lesson.after)
    for (const ch of step) await this.put(ch.id, ch.after)
    this.reviveLayers(!!step.lesson)
    this.undoStack.push(step)
    this.onHistory()
  }

  /** Undo and redo of opening a file */
  private backToLesson(lesson: Lesson | null) {
    const l = lesson && structuredClone(lesson)
    this.onOp({ op: 'lesson', lesson: l })
    this.setLesson(l)
    if (l) this.slideTop(this.fitZoom())
  }

  /** Brings an object to a state (null = gone) here and for everyone, without recording it. */
  private async put(id: string, state: State | null) {
    if (state === null) {
      if (!this.find(id)) return
      await this.apply({ op: 'del', id })
      this.onOp({ op: 'del', id })
    } else {
      const obj = { clipPath: null, ...state } // no holes in it then: none now
      await this.apply({ op: 'mod', obj }) // adds it back if it's gone
      this.onOp({ op: 'mod', obj })
    }
  }

  /** Records and sends the final state of objects after a local change. */
  private commit(...targets: FabricObject[]) {
    if (this.applying) return
    const objs = targets.flatMap((t) => (t instanceof ActiveSelection ? t.getObjects() : [t])) as Obj[]
    this.tx(() => {
      for (const o of objs) {
        if (o._pending || !o.id || isCut(o)) continue
        const after = this.serialize(o)
        this.record({ id: o.id, before: this.known.get(o.id) ?? null, after })
        this.known.set(o.id, after)
        this.onOp({ op: 'mod', obj: { clipPath: null, ...after } })
      }
    })
  }

  /** Sends an in-between state while dragging; not recorded */
  private sendLive(target: FabricObject) {
    if (this.applying || !target) return
    const objs = (target instanceof ActiveSelection ? target.getObjects() : [target]) as Obj[]
    for (const o of objs) if (!o._pending && o.id) {
      const { clipPath: _, ...obj } = this.serialize(o) // holes don't change while dragging
      this.onOp({ op: 'mod', obj })
    }
  }

  // ---------- selection actions ----------

  private reselect(objs: FabricObject[]) {
    const c = this.canvas
    if (objs.length) c.setActiveObject(objs.length === 1 ? objs[0] : new ActiveSelection(objs, { canvas: c }))
    c.requestRenderAll()
  }

  deleteSelection() {
    const objs = this.canvas.getActiveObjects().filter((o) => !this.fixed(o))
    if (!objs.length) return void (this.pinnedSelected && this.onNotice('Закреплённое не удаляется: сначала открепите'))
    this.canvas.discardActiveObject()
    this.tx(() => this.canvas.remove(...objs))
  }

  selectAll() {
    this.canvas.discardActiveObject()
    this.reselect(this.canvas.getObjects().filter((o) => o.selectable && !(o as Obj).locked))
  }

  copy() {
    this.clip = this.canvas.getActiveObjects().map((o) => this.serialize(o))
  }

  get hasClip() {
    return this.clip.length > 0
  }

  async paste(states = this.clip) {
    if (!states.length) return
    const target = this.targetLayer()
    const fresh = states.map((s) => {
      const l = this.layers.find((x) => x.id === s.layer)
      const plain = this.isTeacher ? {} : { fromLesson: false, drag: undefined, secret: undefined } // the student's copy is the student's
      return { ...s, ...plain, slide: this.lesson?.slide, id: newId(), locked: false, layer: l && l.slide === this.lesson?.slide && this.editable(l) ? l.id : target, left: s.left + 24, top: s.top + 24 }
    })
    this.clip = fresh // pasting again steps further
    const objs = await util.enlivenObjects<FabricObject>(fresh)
    const c = this.canvas
    this.setTool('select')
    this.tx(() => objs.forEach((o) => c.add(o))) // one by one: each takes its place in its layer
    this.reselect(objs)
  }

  duplicate() {
    return this.paste(this.canvas.getActiveObjects().map((o) => this.serialize(o)))
  }

  bringToFront() {
    this.reorder(true)
  }

  sendToBack() {
    this.reorder(false)
  }

  private reorder(front: boolean) {
    const c = this.canvas
    const objs = c.getActiveObjects()
    if (!objs.length) return
    c.discardActiveObject()
    const ordered = c.getObjects().filter((o) => objs.includes(o))
    // keep their mutual order: to the front one by one from the bottom, to the back from the top
    if (front) ordered.forEach((o) => c.bringObjectToFront(o))
    else ordered.reverse().forEach((o) => c.sendObjectToBack(o))
    this.resort() // front and back within its own layer
    this.reselect(objs)
    this.onOp({ op: 'order', ids: this.ids() })
  }

  /** Mirrors the selection left-to-right; letters among figures stay readable (mirror.ts) */
  async flip() {
    const c = this.canvas
    const picked = c.getActiveObjects()
    if (!picked.length || picked.some((o) => this.fixed(o))) return
    const cx = c.getActiveObject()!.getCenterPoint().x
    // what is inside a group is sent only with the whole group: such a group is replaced by its mirrored copy
    const copies = new Map<FabricObject, FabricObject>()
    c.discardActiveObject() // back to board coordinates
    for (const o of picked) if (isMixed(o)) copies.set(o, await o.clone())
    const objs = picked.map((o) => copies.get(o) ?? o)
    mirror(objs, cx)
    this.tx(() => {
      for (const [old, o] of copies) {
        const at = c.getObjects().indexOf(old)
        delete (o as Obj).id
        c.remove(old)
        c.add(o)
        c.moveObjectTo(o, at)
      }
      this.commit(...objs.filter((o) => ![...copies.values()].includes(o)))
    })
    if (copies.size) this.onOp({ op: 'order', ids: this.ids() })
    this.reselect(objs)
  }

  get canGroup() {
    return this.canvas.getActiveObjects().length > 1
  }
  get canUngroup() {
    const a = this.canvas.getActiveObject()
    return a instanceof Group && !(a instanceof ActiveSelection) && !whole(a)
  }

  group() {
    const c = this.canvas
    const objs = c.getActiveObjects()
    if (objs.length < 2 || this.theirsSelected) return
    c.discardActiveObject()
    const ordered = c.getObjects().filter((o) => objs.includes(o))
    let g!: Group
    this.tx(() => {
      c.remove(...ordered)
      g = new Group(ordered)
      ;(g as Obj).layer = (ordered.at(-1) as Obj).layer
      const all = ordered as Obj[]
      if (all.some((o) => o.fromLesson)) Object.assign(g, { fromLesson: true, drag: all.every((o) => this.draggable(o)) })
      if (all.some((o) => o.secret)) (g as Obj).secret = all.some((o) => o.secret === 'hidden') ? 'hidden' : 'open'
      c.add(g)
    })
    this.reselect([g])
  }

  ungroup() {
    const c = this.canvas
    const g = c.getActiveObject()
    if (!(g instanceof Group) || g instanceof ActiveSelection || this.theirs(g) || whole(g)) return
    c.discardActiveObject()
    let objs: FabricObject[] = []
    this.tx(() => {
      const at = c.getObjects().indexOf(g)
      c.remove(g)
      const holes = handDown(g)
      objs = g.removeAll()
      holes(objs)
      const { slide, layer, fromLesson, drag, secret } = g as Obj
      // one by one: each takes its place in its layer; then all where the group was
      objs.forEach((o, i) => {
        Object.assign(o, { slide, layer, fromLesson, drag, secret })
        c.add(o)
        c.moveObjectTo(o, at + i)
      })
    })
    this.onOp({ op: 'order', ids: this.ids() })
    this.reselect(objs)
  }

  /** Pins the selection: pinned objects can't be picked, moved or swept until unpinned with the pin tool. */
  lockSelection() {
    const objs = this.canvas.getActiveObjects() as Obj[]
    if (!objs.length || !this.isTeacher) return
    this.canvas.discardActiveObject()
    for (const o of objs) {
      o.locked = true
      this.interactivity(o)
    }
    this.commit(...objs)
    this.canvas.requestRenderAll()
    this.reselect(objs.length === 1 ? objs : []) // one stays selected: its frame shows it's pinned
    this.onNotice('Закреплено: можно выделить, но не сдвинуть. Открепить — кнопкой «Открепить» у выделения')
  }

  private toggleLock(o: Obj) {
    if (!this.isTeacher) return
    o.locked = !o.locked
    this.commit(o)
    this.canvas.requestRenderAll()
  }

  clear() {
    // in a lesson: this slide; the student: not what came with the lesson
    const objs = this.canvas.getObjects().filter((o) => !this.lesson || ((o as Obj).slide === this.lesson.slide && !this.theirs(o)))
    if (!objs.length) return
    this.canvas.discardActiveObject()
    this.tx(() => this.canvas.remove(...objs))
  }

  /** PNG of everything on the board, on the current ruling */
  async exportPng(): Promise<Blob | null> {
    const c = this.canvas
    const objs = c.getObjects().filter((o) => o.visible)
    if (!objs.length) return null
    const pad = 40
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (const o of objs) {
      const r = o.getBoundingRect() // board coordinates
      x0 = Math.min(x0, r.left)
      y0 = Math.min(y0, r.top)
      x1 = Math.max(x1, r.left + r.width)
      y1 = Math.max(y1, r.top + r.height)
    }
    x0 -= pad
    y0 -= pad
    const w = x1 - x0 + pad
    const h = y1 - y0 + pad
    const scale = Math.min(2, 4000 / Math.max(w, h))
    const out = document.createElement('canvas')
    out.width = Math.round(w * scale)
    out.height = Math.round(h * scale)
    const ctx = out.getContext('2d')!
    ctx.fillStyle = this.sheet.bg || '#fff'
    ctx.fillRect(0, 0, out.width, out.height)
    renderPaper(ctx, out.width, out.height, this.sheet, [scale, 0, 0, scale, -x0 * scale, -y0 * scale], scale)
    // the board on its own canvas, so the eraser's holes stay transparent
    const v = c.viewportTransform
    const z = v[0]
    const shot = c.toCanvasElement(scale / z, { left: x0 * z + v[4], top: y0 * z + v[5], width: w * z, height: h * z })
    ctx.drawImage(shot, 0, 0, out.width, out.height)
    return new Promise((r) => out.toBlob(r, 'image/png'))
  }

  /** Board pages (column, row) that have something on them, top to bottom, left to right */
  pagesWithContent(which = (o: Obj) => o.visible && !o._pending) {
    const seen = new Map<string, [number, number]>()
    for (const o of this.canvas.getObjects() as Obj[]) {
      if (isCut(o) || !which(o)) continue
      for (const p of pagesOf(this.sheet, o.getBoundingRect())) seen.set(p.join(','), p)
    }
    return [...seen.values()].sort((a, b) => a[1] - b[1] || a[0] - b[0])
  }

  /** Is it in the PDF: what the student may see, whoever saves */
  private printed(o: Obj) {
    return o.visible && !o._pending && !this.concealed(o)
  }

  /** The area of the slide that is on: all of it, and whatever lies past its edges; null if nothing is there */
  private slideArea() {
    const box = this.slideBox()
    let { w: x1, h: y1 } = box
    const k = 297 / x1 // a slide is as wide as an A4 on its side
    let x0 = 0, y0 = 0, any = false
    for (const o of this.canvas.getObjects() as Obj[]) {
      if (!this.printed(o) || isCut(o)) continue
      const r = o.getBoundingRect()
      any = true
      const past = r.left < 0 || r.top < 0 || r.left + r.width > box.w || r.top + r.height > box.h
      const pad = past ? box.w / 50 : 0 // not right at the edge of the page
      x0 = Math.min(x0, r.left - pad)
      y0 = Math.min(y0, r.top - pad)
      x1 = Math.max(x1, r.left + r.width + pad)
      y1 = Math.max(y1, r.top + r.height + pad)
    }
    const w = x1 - x0
    const h = y1 - y0
    return any ? { x0, y0, w, h, mmW: w * k, mmH: h * k } : null
  }

  /**
   * PDF to look through after the lesson, the same for both: without what is hidden from the student.
   * A lesson: every slide a page. A board: every page with something on it, of the chosen size.
   */
  async exportPdf(onProgress?: (done: number, total: number) => void): Promise<Blob | null> {
    const box = pageBox(this.sheet)
    const pages = this.lesson
      ? slidesOf(this.lesson).flatMap(({ id }) => {
          const a = this.asSlide(id, () => this.slideArea())
          return a ? [{ id, ...a }] : []
        })
      : this.pagesWithContent((o) => this.printed(o)).map(([i, j]) => ({ id: null, ...box, x0: i * box.w, y0: j * box.h }))
    if (!pages.length) return null
    const c = this.canvas
    const out: PdfPage[] = []
    for (const { id, x0, y0, w, h, mmW, mmH } of pages) {
      onProgress?.(out.length + 1, pages.length)
      const scale = Math.min(2, 2400 / (id ? w : Math.max(w, h)), 6000 / Math.max(w, h)) // ~190 dpi on A4
      const cv = document.createElement('canvas')
      cv.width = Math.round(w * scale)
      cv.height = Math.round(h * scale)
      const ctx = cv.getContext('2d')!
      this.asSlide(id, () => {
        ctx.fillStyle = this.sheet.bg || '#fff'
        ctx.fillRect(0, 0, cv.width, cv.height)
        // whole cells on every page of a board; a slide looks as on the screen
        renderPaper(ctx, cv.width, cv.height, this.sheet, [scale, 0, 0, scale, -x0 * scale, -y0 * scale], scale, !id)
        const v = c.viewportTransform
        const z = v[0]
        const shot = c.toCanvasElement(scale / z, {
          left: x0 * z + v[4],
          top: y0 * z + v[5],
          width: w * z,
          height: h * z,
          filter: (o) => this.printed(o as Obj),
        })
        ctx.drawImage(shot, 0, 0, cv.width, cv.height)
      })
      const blob = await new Promise<Blob | null>((r) => cv.toBlob(r, 'image/jpeg', 0.9))
      if (!blob) continue
      out.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), width: cv.width, height: cv.height, mmW, mmH })
      await new Promise((r) => setTimeout(r)) // let the page breathe on long boards
    }
    return makePdf(out)
  }

  /**
   * Puts pictures (imported PDF pages) one per board page, down from the first empty
   * page in the column on screen, into the current layer like any picture, and selects
   * them so they can be moved or cropped right away. One undo step removes them all.
   */
  async placePages(files: Blob[]) {
    const c = this.canvas
    const { w, h } = pageBox(this.sheet)
    const center = this.viewCenter()
    const col = Math.floor(center.x / w)
    const used = new Set(this.pagesWithContent().map((p) => p.join(',')))
    let row = Math.floor(center.y / h)
    while (used.has(`${col},${row}`)) row++
    const imgs: FabricImage[] = []
    for (const f of files) {
      const img = await FabricImage.fromURL(await downscale(f, 1800, 'image/jpeg'))
      imgs.push(img)
    }
    this.tx(() => {
      imgs.forEach((img, k) => {
        const s = Math.min(w / img.width, h / img.height)
        const cx = col * w + w / 2
        const cy = (row + k) * h + h / 2
        img.set({ left: cx, top: cy, originX: 'center', originY: 'center', scaleX: s, scaleY: s })
        c.add(img)
      })
    })
    this.setTool('select')
    this.reselect(imgs)
    // show the first imported page whole
    const zoom = Math.min(c.width / w, c.height / h) * 0.95
    this.lookAt(col * w + w / 2, row * h + h / 2, Math.min(5, Math.max(0.2, zoom)))
  }

  /**
   * Replaces the board with an opened file: Fabric JSON in board coordinates, and the layers it uses
   * (added on top of mine). Objects without a layer go to the current one. One undo brings back what
   * was here before. Shows the first page. Returns how many objects came in.
   */
  async replaceWith(json: Record<string, unknown>[], layers: Layer[] = [], lesson: Lesson | null = null): Promise<number> {
    const c = this.canvas
    const objs = (await util.enlivenObjects<FabricObject>(json)) as Obj[]
    // group frames were measured with the other app's fonts: fit each group to what it holds now
    // (where the letters came out as they were there, it already fits)
    const refit = (o: FabricObject, was: Record<string, unknown>): boolean => {
      if (o instanceof Group) {
        const inside = (was.objects ?? []) as Record<string, unknown>[]
        const parts = o.getObjects().map((c, i) => refit(c, inside[i] ?? {}))
        if (!parts.includes(true)) return false
        o.triggerLayout()
        return true
      }
      return o instanceof FabricText && (Math.abs(o.width - Number(was.width)) > 1 || Math.abs(o.height - Number(was.height)) > 1)
    }
    objs.forEach((o, i) => refit(o, json[i]))
    // the file's layers replace mine (kept aside: Ctrl+Z brings back the objects, and with them their layers)
    for (const l of this.layers) this.seenLayers.set(l.id, l)
    let list = validLayers(layers)
    const drawable = (l: Layer) => this.editable(l)
    if (!list.some(drawable)) list = [...list, { id: 'L' + newId(), name: list.length ? 'Мои записи' : 'Слой 1' }]
    c.discardActiveObject()
    const old = c.getObjects()
    const before = this.lesson && structuredClone(this.lesson)
    const steps = this.undoStack.length
    if (lesson || before) this.onOp({ op: 'lesson', lesson })
    this.setLesson(lesson)
    this.tx(() => {
      if (old.length) c.remove(...old)
      this.layers = list
      this.activeLayer = list.filter(drawable).at(-1)!.id
      this.layersChanged()
      for (const o of objs) {
        delete o.id // ours, fresh: the same file may be opened twice
        o.setCoords()
        c.add(o)
      }
    })
    if (lesson || before) {
      if (this.undoStack.length > steps) this.undoStack.at(-1)!.lesson = { before, after: lesson && structuredClone(lesson) }
      else this.undoStack = [] // both empty: no step to hang it on
    }
    this.onHistory()
    this.setTool('select')
    if (lesson) this.slideTop(clampZoom(this.fitZoom() * (lesson.zoom ?? 1)))
    else this.goToPage(0, 0)
    return objs.length
  }

  /** Layers that objects brought back by undo/redo stand in, if a file has replaced them since */
  private reviveLayers(file = false) {
    const have = new Set(this.layers.map((l) => l.id))
    const need = new Map<string, string | undefined>()
    for (const o of this.canvas.getObjects() as Obj[]) if (o.layer && !have.has(o.layer)) need.set(o.layer, o.slide)
    // a file brought back: its empty layers too (what is written goes to one)
    if (file && this.lesson) {
      const ids = new Set(slidesOf(this.lesson).map((s) => s.id))
      for (const [id, l] of this.seenLayers) if (l.slide && ids.has(l.slide) && !have.has(id)) need.set(id, l.slide)
    }
    if (!need.size) return
    // in the order they had (the map keeps it), then any never seen
    for (const [id, l] of this.seenLayers) if (need.delete(id)) this.layers.push(l)
    for (const [id, slide] of need) this.layers.push({ ...this.freshLayer(this.lesson ? slide : undefined), id })
    this.layersChanged()
  }

  // ---------- pictures ----------

  async addImage(file: Blob) {
    const url = await downscale(file, 1600)
    const img = await FabricImage.fromURL(url)
    const c = this.canvas
    const center = this.viewCenter()
    const vw = c.width / c.getZoom()
    const scale = Math.min(1, (vw * 0.6) / img.width)
    img.set({ left: center.x, top: center.y, originX: 'center', originY: 'center', scaleX: scale, scaleY: scale })
    c.add(img)
    this.setTool('select')
    c.setActiveObject(img)
  }

  get canCrop() {
    return !this.cropping && this.canvas.getActiveObject() instanceof FabricImage && !this.pinnedSelected && !this.theirsSelected
  }

  get canUncrop() {
    const a = this.canvas.getActiveObject()
    return !this.cropping && a instanceof FabricImage && isCropped(a)
  }

  /** A frame over the selected picture; move and resize it, then finishCrop(true) */
  startCrop() {
    const c = this.canvas
    const img = c.getActiveObject()
    if (!(img instanceof FabricImage) || this.cropping) return
    c.discardActiveObject()
    const frame = cropFrame(img) as Obj
    frame._pending = true
    this.applying = true
    c.add(frame)
    this.applying = false
    c.forEachObject((o) => (o.evented = o === frame))
    frame.selectable = true
    this.cropping = { img, frame }
    c.setActiveObject(frame)
    c.requestRenderAll()
    this.onCrop()
  }

  finishCrop(apply: boolean) {
    const cr = this.cropping
    if (!cr) return
    const c = this.canvas
    this.cropping = null
    this.applying = true
    c.discardActiveObject()
    c.remove(cr.frame)
    this.applying = false
    if (apply) applyCrop(cr.img, cr.frame as unknown as Rect)
    c.forEachObject((o) => this.interactivity(o))
    if (this.tool === 'select') c.setActiveObject(cr.img)
    c.requestRenderAll()
    if (apply) this.commit(cr.img)
    this.onCrop()
  }

  uncropSelection() {
    const img = this.canvas.getActiveObject()
    if (!(img instanceof FabricImage)) return
    uncrop(img)
    this.canvas.requestRenderAll()
    this.commit(img)
  }

  // ---------- bookmarks ----------

  /** The bookmarks of the lesson that is on (of the board, without one) */
  get bookmarksHere() {
    const ids = new Set(slidesOf(this.lesson).map((s) => s.id))
    return this.bookmarks.filter((b) => (b.slide ? ids.has(b.slide) : !this.lesson))
  }

  addBookmark(name: string) {
    const c = this.viewCenter()
    this.bookmarks.push({ id: newId(), name, x: c.x, y: c.y, z: this.canvas.getZoom(), ...(this.lesson ? { slide: this.lesson.slide } : {}) })
    this.bookmarksChanged()
  }

  removeBookmark(id: string) {
    this.bookmarks = this.bookmarks.filter((b) => b.id !== id)
    this.bookmarksChanged()
  }

  goTo(b: Bookmark) {
    if (b.slide && this.isTeacher) this.goSlide(b.slide)
    this.lookAt(b.x, b.y, Math.min(5, Math.max(0.2, b.z)))
  }

  /** Bookmarks from an opened file, besides mine */
  mergeBookmarks(list: unknown) {
    if (!Array.isArray(list)) return
    const add = list.filter(validBookmark)
    if (!add.length) return
    const ids = new Set(add.map((b) => b.id)) // the same board opened again: its slides have new ids
    this.bookmarks = [...this.bookmarks.filter((b) => !ids.has(b.id)), ...add]
    this.bookmarksChanged()
  }

  /** Everything on the board to save, bottom to top, each object with the page its middle is on */
  contents() {
    const { w, h } = pageBox(this.sheet)
    return (this.canvas.getObjects() as Obj[])
      .filter((o) => !o._pending && (this.isTeacher || !this.concealed(o)))
      .map((o) => {
        const r = o.getBoundingRect()
        const page: [number, number] = [Math.floor((r.left + r.width / 2) / w), Math.floor((r.top + r.height / 2) / h)]
        const obj: State = { ...this.serialize(o), layer: o.layer ?? BASE_LAYER }
        if (!this.isTeacher) delete obj.secret // in the student's file everything shows
        return { obj, page }
      })
  }

  /** The layers to save; the student's copy has none that are hidden from them, unless something there was opened */
  layersToSave(): Layer[] {
    if (this.isTeacher) return this.layers
    return this.layers
      .filter((l) => !l.studentHidden || (this.canvas.getObjects() as Obj[]).some((o) => (o.layer ?? BASE_LAYER) === l.id && !this.concealed(o)))
      .map(({ studentHidden: _, ...l }) => l)
  }

  private bookmarksChanged() {
    this.onBookmarks()
    this.onOp({ op: 'bookmarks', list: this.bookmarks })
  }

  // ---------- sync ----------

  /** Full state of an object, in board coordinates even when it sits in a selection */
  private serialize(o: FabricObject): State {
    const sel = o.group
    if (!(sel instanceof ActiveSelection)) return o.toObject()
    // for a moment out of the selection, whose moving, turning and mirroring are not yet its own
    const keep = { angle: o.angle, flipX: o.flipX, flipY: o.flipY, left: o.left, top: o.top, scaleX: o.scaleX, scaleY: o.scaleY, skewX: o.skewX, skewY: o.skewY }
    util.addTransformToObject(o, sel.calcOwnMatrix())
    const plain = o.toObject()
    o.set(keep)
    return plain
  }

  private find(id: string) {
    return this.canvas.getObjects().find((o) => (o as Obj).id === id) as Obj | undefined
  }

  private ids() {
    return (this.canvas.getObjects() as Obj[]).filter((o) => !o._pending && o.id).map((o) => o.id!)
  }

  snapshot(): Op {
    return {
      op: 'sync',
      objs: this.canvas.getObjects().filter((o) => !(o as Obj)._pending).map((o) => this.serialize(o)),
      sheet: this.sheet,
      bookmarks: this.bookmarks,
      layers: this.layers,
      lesson: this.lesson,
    }
  }

  setSheet(patch: Partial<Sheet>, send = true) {
    this.sheet = validSheet({ ...this.sheet, ...patch })
    const cur = slidesOf(this.lesson).find((s) => s.id === this.lesson!.slide)
    if (cur) cur.sheet = slideSheet(this.sheet) // each slide keeps its own ruling
    this.updateView()
    this.onSheet()
    if (send) this.onOp({ op: 'sheet', sheet: this.sheet })
  }

  private received: Promise<void> = Promise.resolve()
  /**
   * What the other side did, one by one in the order it was done: a picture takes a while to load, and
   * what came after it must not get under it, nor a deletion come before what it deletes.
   */
  receive(op: Op) {
    this.received = this.received
      .then(() => Promise.race([this.apply(op), new Promise<void>((r) => setTimeout(r, 5000))]))
      .catch((e) => console.error(e))
  }

  async apply(op: Op): Promise<void> {
    const c = this.canvas
    if (op.op === 'sheet') return this.setSheet(op.sheet, false)
    if (op.op === 'lesson') {
      const lesson = op.lesson && validLesson(op.lesson)
      this.setLesson(lesson)
      if (lesson) this.slideTop(this.fitZoom())
      return
    }
    if (op.op === 'slide') return this.goSlide(op.id, false)
    if (op.op === 'free') return this.setFree(!!op.on, false)
    if (op.op === 'layers') {
      const list = validLayers(op.list)
      if (!list.length) return
      this.layers = list
      return this.layersChanged(false)
    }
    if (op.op === 'bookmarks') {
      this.bookmarks = op.list.filter(validBookmark)
      return this.onBookmarks()
    }
    if (op.op === 'order') {
      const pos = new Map(op.ids.map((id, i) => [id, i]))
      const sorted = [...(c.getObjects() as Obj[])].sort((a, b) => (pos.get(a.id!) ?? 1e9) - (pos.get(b.id!) ?? 1e9))
      sorted.forEach((o, i) => c.moveObjectTo(o, i))
      this.resort()
    } else if (op.op === 'del') {
      const o = this.find(op.id)
      this.known.delete(op.id)
      if (!o) return
      if (c.getActiveObjects().includes(o)) c.discardActiveObject()
      this.applying = true
      c.remove(o)
      this.applying = false
    } else if (op.op === 'mod') {
      const o = this.find(op.obj.id)
      if (!o) {
        const { clipPath, ...obj } = op.obj
        return this.apply({ op: 'add', obj: clipPath ? op.obj : obj })
      }
      // holes the eraser made: null — none, not mentioned — as they are
      if ('clipPath' in op.obj && JSON.stringify(op.obj.clipPath ?? null) !== JSON.stringify(this.known.get(op.obj.id)?.clipPath ?? null)) {
        const mask = op.obj.clipPath ? (await util.enlivenObjects<FabricObject>([op.obj.clipPath]))[0] : undefined
        o.clipPath = mask
        o.set('dirty', true)
      }
      if (o instanceof IText && o.isEditing) return
      if (c.getActiveObjects().includes(o)) c.discardActiveObject()
      const props = { ...op.obj }
      for (const k of NOT_SYNCED_ON_MOD) delete props[k]
      const prevLayer = (o as Obj).layer
      o.set(props)
      if (o instanceof IText) {
        o.initDimensions()
        this.onFont(o)
      }
      o.setCoords()
      const layer = (o as Obj).layer
      if (layer !== prevLayer) c.moveObjectTo(o, this.layerTopIndex(layer ?? BASE_LAYER, o)) // moved to another layer
      this.interactivity(o)
      this.known.set(op.obj.id, { ...(this.known.get(op.obj.id) ?? {}), ...op.obj })
    } else {
      if (op.op === 'sync' && op.sheet) this.setSheet(op.sheet, false)
      const lesson = op.op === 'sync' && op.lesson && validLesson(op.lesson)
      // the teacher's lesson stands; without one (say, the page was reloaded) it comes back from the student
      if (lesson && !(this.isTeacher && this.lesson)) this.adoptLesson(lesson, validLayers((op as { layers?: Layer[] }).layers))
      else if (op.op === 'sync' && op.layers && !(this.isTeacher && this.lesson && !op.lesson)) {
        // both sides may have made layers before meeting: the teacher's come first on both screens, then
        // those of the student that have something in them
        const theirs = validLayers(op.layers)
        const used = (l: Layer, objs: { layer?: string }[]) => objs.some((o) => (o.layer ?? BASE_LAYER) === l.id)
        const without = (a: Layer[], b: Layer[]) => a.filter((l) => !b.some((x) => x.id === l.id))
        if (this.isTeacher) this.layers = [...this.layers, ...without(theirs, this.layers).filter((l) => used(l, op.objs))]
        else this.layers = [...theirs, ...without(this.layers, theirs).filter((l) => used(l, this.canvas.getObjects() as Obj[]))]
        this.layersChanged(false)
      }
      if (op.op === 'sync' && op.bookmarks?.length) {
        const have = new Set(this.bookmarks.map((b) => b.id))
        const add = op.bookmarks.filter((b) => validBookmark(b) && !have.has(b.id))
        if (add.length) {
          this.bookmarks.push(...add)
          this.onBookmarks()
        }
      }
      const list = op.op === 'add' ? [op.obj] : op.objs
      const slides = op.op === 'sync' && this.lesson ? new Set(slidesOf(this.lesson).map((s) => s.id)) : null
      const fresh = list.filter((x) => x?.id && !this.find(x.id) && (!slides || slides.has(x.slide)))
      if (!fresh.length) return
      const objs = await util.enlivenObjects<FabricObject>(fresh)
      this.applying = true
      for (const o of objs as Obj[]) {
        if (this.find(o.id!)) continue
        c.add(o)
        c.moveObjectTo(o, this.layerTopIndex(o.layer ?? BASE_LAYER, o))
        this.known.set(o.id!, this.serialize(o))
      }
      this.applying = false
    }
    c.requestRenderAll()
  }

  // ---------- view ----------

  sceneToScreen(x: number, y: number) {
    const v = this.canvas.viewportTransform
    return { x: v[0] * x + v[4], y: v[3] * y + v[5] }
  }

  viewCenter() {
    const c = this.canvas
    const v = c.viewportTransform
    return new Point((c.width / 2 - v[4]) / v[0], (c.height / 2 - v[5]) / v[3])
  }

  /** Shows board point (x, y) in the middle of the screen at the given zoom */
  lookAt(x: number, y: number, zoom: number) {
    const c = this.canvas
    c.setViewportTransform([zoom, 0, 0, zoom, c.width / 2 - x * zoom, c.height / 2 - y * zoom])
    this.updateView()
  }

  zoomBy(f: number) {
    const c = this.canvas
    const zoom = Math.min(5, Math.max(0.2, c.getZoom() * f))
    c.zoomToPoint(new Point(c.width / 2, c.height / 2), zoom)
    this.updateView()
  }

  resetZoom() {
    const c = this.canvas
    c.zoomToPoint(new Point(c.width / 2, c.height / 2), 1)
    this.updateView()
  }

  /** Shows a whole page (column, row) */
  goToPage(i: number, j: number) {
    const c = this.canvas
    const { w, h } = pageBox(this.sheet)
    const zoom = Math.min(5, Math.max(0.2, Math.min(c.width / w, c.height / h) * 0.95))
    this.lookAt(i * w + w / 2, j * h + h / 2, zoom)
  }

  /** Back to the start of the board: its top-left corner at 100% */
  home() {
    if (this.lesson) return this.slideTop(this.fitZoom())
    this.canvas.setViewportTransform([1, 0, 0, 1, 0, 0])
    this.updateView()
  }

  resize() {
    this.canvas.setDimensions({ width: this.wrap.clientWidth, height: this.wrap.clientHeight })
    this.updateView()
  }

  private updateView() {
    drawPaper(this.paperEl, this.sheet, this.canvas.viewportTransform)
    this.onViewport()
  }
}

const POINTER_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle cx="10" cy="10" r="6" fill="#ef4444" fill-opacity=".85" stroke="#fff" stroke-width="2"/></svg>',
)}") 10 10, crosshair`

function clampZoom(z: number) {
  return Math.min(5, Math.max(0.2, z))
}

/** The part of the sheet that is a slide's own */
function slideSheet({ paper, color, unit, bg }: Sheet): Partial<Sheet> {
  return { paper, color, unit, bg }
}

/** A table or a formatted text of the lesson editor: one thing, not to be taken apart into lines and words */
function whole(g: FabricObject) {
  const ed = (g as { ed?: Record<string, unknown> }).ed
  return !!(ed?.table || ed?.rich)
}

function validLayers(list: unknown): Layer[] {
  if (!Array.isArray(list)) return []
  return list
    .filter((l) => l && typeof l.id === 'string' && typeof l.name === 'string')
    .map((l) => ({ id: l.id, name: String(l.name).slice(0, 40), locked: !!l.locked, studentHidden: !!l.studentHidden, studentDraggable: !!l.studentDraggable, ...(typeof l.slide === 'string' ? { slide: l.slide } : {}) }))
}

/** One change per object: its state before the step and after it, in the order first touched */
function squash(changes: Change[]): Change[] {
  const by = new Map<string, Change>()
  for (const c of changes) {
    const had = by.get(c.id)
    if (had) had.after = c.after
    else by.set(c.id, { ...c })
  }
  return [...by.values()].filter((c) => c.before !== null || c.after !== null)
}

function validBookmark(b: Bookmark) {
  return b && typeof b.id === 'string' && typeof b.name === 'string' && [b.x, b.y, b.z].every(Number.isFinite) && b.z > 0
}

function isCut(o: FabricObject) {
  return o.globalCompositeOperation === 'destination-out'
}

function snap15(o: { x: number; y: number }, p: Point) {
  const dx = p.x - o.x
  const dy = p.y - o.y
  const len = Math.hypot(dx, dy)
  const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 12)) * (Math.PI / 12)
  return new Point(o.x + len * Math.cos(a), o.y + len * Math.sin(a))
}

async function downscale(file: Blob, max: number, as?: 'image/jpeg'): Promise<string> {
  const bmp = await createImageBitmap(file)
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height))
  const cv = document.createElement('canvas')
  cv.width = Math.round(bmp.width * k)
  cv.height = Math.round(bmp.height * k)
  cv.getContext('2d')!.drawImage(bmp, 0, 0, cv.width, cv.height)
  const type = as ?? (file.type === 'image/png' ? 'image/png' : 'image/jpeg')
  let url = cv.toDataURL(type, 0.85)
  if (url.length > 1_500_000) url = cv.toDataURL('image/jpeg', 0.8) // big screenshots: png is wasteful
  return url
}
