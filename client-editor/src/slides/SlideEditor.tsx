// Editor of one slide: Fabric canvas + toolbar + properties + layers panel.
// The scene is loaded once on mount (keyed by slide id) and emitted upward on
// every change; Fabric owns the live state in between.
import { Suspense, lazy, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { SubjectContext, TOOLSETS, toolsetFor, type Toolset } from './toolset'
import { ActiveSelection, Canvas, Control, controlsUtils, util, Ellipse, FabricImage, Group, Path, PencilBrush, Point, Polygon, Polyline, Rect, Textbox, type FabricObject, type TPointerEventInfo } from 'fabric'
import type { Scene, SceneObject } from '../types'
import { SLIDE_HEIGHT, SLIDE_WIDTH } from '../types'
import { uniqueName, type Media } from '../lessonFile'
import { pickMediaFiles } from '../fileAccess'
import { nanoid } from '../nanoid'
import {
  backgroundSlide, enliven, fitToWidth, imageObject, imageSize, mediaResolver, pageOf, serialize, toSceneObject, type Obj, type Page,
} from './scene'
import { DEFAULT_PAPER_COLOR, PAPERS, applyPaper } from './paper'
import {
  DEFAULT_MARK_STYLE, MARKS, MORPHEME_MARKS, SENTENCE_MARKS, SHAPES, buildMark, buildShape, markHeight,
  type MarkKind, type MarkStyle, type ShapeKind,
} from './marks'
import { ColorField, ToolMenu, type PickColor } from './controls'
import { RICH_DEFAULT, buildRich, rememberRichLook, richStart, htmlFromText, richEmpty, richOrigin, type RichSpec } from './richtext'
import { RichEditor } from './RichEditor'
import { applyCrop, cropFrame, isCropped, uncrop } from './crop'
import { loadInto } from './render'
import { mirror } from './mirror'
import { mapObjects, normalizeLayers, type SlideLayer } from './model'
import { CLIP_MIME, getClip, setClip } from './clipboard'
import type { FormulaSpec, RenderedFormula } from './formula'
import { DEFAULT_TABLE, MAX_COLS, MAX_ROWS, buildTable, cellAt, cellBox, gridAt, isCovered, mergeCells, mergeOf, unmergeCell, moveEdge, resizeTable, tableEdges, tableShares, type TableSpec } from './table'
import { angleMark, distToSegment, dragTriangle, figureVertices, isoscelesFrom, labelPlaces, letteringOrder, segmentsOf, ticksMark } from './geometry'

/** Marks set by clicking on a figure: equal angles at a vertex, equal-side ticks on a side */
type FigureTool = 'angleMark' | 'tickMark'
const FIGURE_TOOLS: Record<FigureTool, { label: string; icon: string; title: string }> = {
  angleMark: { label: 'Равные углы', icon: '∠', title: 'Дуга угла: кликните у вершины фигуры (одна, две, три дуги; прямой угол — квадратик)' },
  tickMark: { label: 'Равные отрезки', icon: '⫽', title: 'Штрихи равенства: кликните у стороны фигуры или у линии' },
}
const isFigureTool = (t: unknown): t is FigureTool => t === 'angleMark' || t === 'tickMark'
const PAPER_ICONS: Record<string, string> = { none: '□', 'grid-s': '▦', 'grid-m': '▦', 'grid-l': '▦', 'lines-s': '☰', 'lines-m': '☰', 'lines-l': '☰', propis: '⫽', calligraphy: '✒' }
const BASIC_LINES: MarkKind[] = ['line', 'arrow', 'segment', 'dashed']
const LINE_HIT = 10 // slide px around a thin line that a click still catches
const VERTEX_PICK = 40 // slide px around a vertex / side that a click catches
/** A figure whose vertices can be dragged one by one: a plain polygon (not a line mark) or a rectangle */
const isPointsFigure = (o: FabricObject) =>
  ((o instanceof Polygon || (o instanceof Rect && !o.excludeFromExport)) && !(o as FabricObject & { mark?: unknown }).mark) || isLineMark(o)
/** A straight line, arrow, segment or dashed line drawn with «Линии»: its ends can be dragged */
const isLineMark = (o: FabricObject) => {
  const m = (o as FabricObject & { mark?: { kind: string } }).mark
  return o instanceof Path && !!m && MARKS[m.kind as MarkKind]?.drag === 'line'
}

/** Handles on a line's two ends: the dragged end goes where pulled (Shift — steps of 15°), the other one stays */
function lineEndControls(): Record<string, Control> {
  const start = new WeakMap<object, Point>()
  const out: Record<string, Control> = {}
  // the line runs from (0, 0) to (w, 0) in its path's own coordinates
  const endOf = (o: Path, i: number) => {
    const w = (o as Path & { mark: { w: number } }).mark.w
    return new Point((i ? w : 0) - o.pathOffset.x, -o.pathOffset.y)
  }
  ;[0, 1].forEach(i => {
    out['e' + i] = new Control({
      cursorStyle: 'pointer',
      positionHandler: (_dim, _m, o) => endOf(o as Path, i).transform(util.multiplyTransformMatrices(o.getViewportTransform(), o.calcTransformMatrix())),
      actionHandler: (e, transform, x, y) => {
        const o = transform.target as Path & Obj
        if (!start.has(transform)) start.set(transform, endOf(o, 1 - i).transform(o.calcTransformMatrix()))
        const fixed = start.get(transform)!
        let ang = Math.atan2(y - fixed.y, x - fixed.x)
        if (e.shiftKey) ang = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12)
        const len = Math.max(8, Math.hypot(x - fixed.x, y - fixed.y))
        const moved = new Point(fixed.x + Math.cos(ang) * len, fixed.y + Math.sin(ang) * len)
        const [a, b] = i ? [fixed, moved] : [moved, fixed] // the line keeps its direction: the arrowhead stays at its end
        const m = o.mark!
        const fresh = buildMark(m.kind as MarkKind, len, m.h, { stroke: typeof o.stroke === 'string' ? o.stroke : '#000', strokeWidth: o.strokeWidth }) as Path & Obj
        o._setPath(fresh.path)
        o.set({ angle: Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0, flipX: false, flipY: false })
        o.mark = { ...m, w: len }
        o.setPositionByOrigin(new Point((a.x + b.x) / 2, (a.y + b.y) / 2), 'center', 'center')
        o.setCoords()
        return true
      },
      actionName: 'modifyLine',
    })
  })
  return out
}

/** Handles on a rectangle's corners: the dragged corner goes where pulled, the opposite one stays, it stays a rectangle (and keeps its turn) */
function rectCornerControls(): Record<string, Control> {
  const corners: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
  const start = new WeakMap<object, { opposite: Point }>()
  const out: Record<string, Control> = {}
  corners.forEach(([sx, sy], i) => {
    out['c' + i] = new Control({
      cursorStyle: 'pointer',
      positionHandler: (_dim, _m, o) => {
        const r = o as Rect
        return new Point(sx * r.width / 2, sy * r.height / 2).transform(util.multiplyTransformMatrices(o.getViewportTransform(), o.calcTransformMatrix()))
      },
      actionHandler: (_e, transform, x, y) => {
        const r = transform.target as Rect
        if (!start.has(transform)) start.set(transform, { opposite: new Point(-sx * r.width / 2, -sy * r.height / 2).transform(r.calcTransformMatrix()) })
        const { opposite } = start.get(transform)!
        const a = util.degreesToRadians(r.angle)
        const cos = Math.cos(a), sin = Math.sin(a)
        const dx = x - opposite.x, dy = y - opposite.y
        const w = Math.max(10, sx * (dx * cos + dy * sin)), h = Math.max(10, sy * (-dx * sin + dy * cos)) // in the rectangle's own axes
        const cx = opposite.x + (sx * w / 2) * cos - (sy * h / 2) * sin, cy = opposite.y + (sx * w / 2) * sin + (sy * h / 2) * cos
        r.set({ width: w, height: h, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0, flipX: false, flipY: false })
        r.setPositionByOrigin(new Point(cx, cy), 'center', 'center')
        r.setCoords()
        return true
      },
      actionName: 'modifyRect',
    })
  })
  return out
}

type AlignHow = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom' | 'hspread' | 'vspread'
const ALIGN: { key: AlignHow; icon: string; label: string; many?: boolean }[] = [
  { key: 'left', icon: '⇤', label: 'По левому краю' },
  { key: 'hcenter', icon: '↔', label: 'По центру' },
  { key: 'right', icon: '⇥', label: 'По правому краю' },
  { key: 'top', icon: '⇡', label: 'По верху' },
  { key: 'vcenter', icon: '↕', label: 'По середине' },
  { key: 'bottom', icon: '⇣', label: 'По низу' },
  { key: 'hspread', icon: '⟷', label: 'Распределить по горизонтали', many: true },
  { key: 'vspread', icon: '⇳', label: 'Распределить по вертикали', many: true },
]
const SNAP_PX = 7 // screen px within which a dragged edge/center sticks to another's
const GUIDE_COLOR = '#ec4899'

// MathLive + MathJax: fetched on the first «∑ Формула»
const FormulaDialog = lazy(() => import('./FormulaDialog'))

interface Props {
  scene: Scene
  media: Media
  onAddMedia: (name: string, blob: Blob) => void
  onChange: (scene: Scene) => void
  onError: (text: string) => void
  /** New slides to insert right after this one (multi-page PDF, Chattern board); `replace` — instead of this (empty) one */
  onInsertSlides: (scenes: Scene[], replace?: boolean) => void
  /** A work block: mark the page as the student's sheet */
  sheet?: boolean
  /** «Просмотр»: shown at the foot of the layers column, level with the slide's bottom */
  onPreview?: () => void
}

const HISTORY_LIMIT = 100
const PASTE_OFFSET = 24

export function SlideEditor(props: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null) // the slide and what is laid over it (table edge handles)
  // An object is being moved/resized/rotated: overlays tied to it hide meanwhile
  const [transforming, setTransforming] = useState(false)
  // A table edge being dragged: which, and by how many screen px so far
  const [edgeDrag, setEdgeDrag] = useState<{ axis: 'col' | 'row'; k: number; d: number } | null>(null)
  // «Объединить клетки» mode on the selected table, and the cells being swept (corners)
  const [mergeMode, setMergeMode] = useState(false)
  // A triangle/polygon showing handles on its vertices instead of the frame
  const pointsEditRef = useRef<Obj | null>(null)
  const [pointsEdit, setPointsEdit] = useState<Obj | null>(null)
  const mergeModeRef = useRef(false)
  mergeModeRef.current = mergeMode
  const [sweep, setSweep] = useState<{ a: { r: number; c: number }; b: { r: number; c: number } } | null>(null)
  const fcRef = useRef<Canvas | null>(null)
  const [objects, setObjects] = useState<Obj[]>([])
  // Layers of the slide (bottom → top); part of the scene, so changes go through undo too
  const layersRef = useRef<SlideLayer[]>(normalizeLayers(props.scene).layers!)
  const [activeLayer, setActiveLayer] = useState<string>(() => topEditable(layersRef.current)?.id ?? layersRef.current[0].id)
  const activeLayerRef = useRef(activeLayer)
  activeLayerRef.current = activeLayer
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [renaming, setRenaming] = useState<string | null>(null)
  const [active, setActive] = useState<Obj[]>([])
  const { subject, pick: toolsetPick, setPick: setToolsetPick } = useContext(SubjectContext)
  const toolset: Toolset = toolsetPick?.subject === subject ? toolsetPick.set : toolsetFor(subject)
  // the mode belongs to the selected table: leave it when the selection changes to something else
  useEffect(() => { if (!(active.length === 1 && active[0].table)) setMergeMode(false) }, [active])
  const [, force] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  // Freehand drawing: pencil or translucent marker (Shift — straight line)
  const [drawing, setDrawing] = useState<null | 'pencil' | 'marker'>(null)
  const [brushes, setBrushes] = useState({ pencil: { color: '#1d4ed8', width: 6 }, marker: { color: '#facc15', width: 24 } })
  // Drawn-by-drag tool (lines, marks, axes), polygon by points, or the slide pipette
  const [eraserSize, setEraserSize] = useState(30)
  const eraserSizeRef = useRef(eraserSize)
  eraserSizeRef.current = eraserSize
  const [tool, setTool] = useState<null | MarkKind | 'polygon' | 'triangle3' | 'iso3' | 'pipette' | 'eraser' | 'broom' | 'text' | FigureTool>(null)
  const [markCount, setMarkCount] = useState(1) // arcs / ticks: 1, 2, 3 for different equal pairs
  const markCountRef = useRef(markCount)
  markCountRef.current = markCount
  const [markStyle, setMarkStyle] = useState<MarkStyle>(DEFAULT_MARK_STYLE)
  const pipetteDone = useRef<((c: string | null) => void) | null>(null)
  const [cropping, setCropping] = useState<{ img: FabricImage; frame: Rect } | null>(null)
  const pageRef = useRef<Page>(pageOf(props.scene))
  const [dropping, setDropping] = useState(false)
  // Formula being typed: a new one (obj null) or an existing picture being changed
  const [formula, setFormula] = useState<{ obj: Obj | null; spec: FormulaSpec } | null>(null)
  // Text of a table cell being typed (an input laid over the cell)
  type CellEdit = { obj: Obj; index: number; value: string; box: { left: number; top: number; width: number; height: number; font: number } }
  const [cellEdit, setCellEditState] = useState<CellEdit | null>(null)
  const [richEdit, setRichEdit] = useState<{ obj: Obj; left: number; top: number; scale: number; fresh: boolean } | null>(null)
  const [richHost, setRichHost] = useState<HTMLDivElement | null>(null) // the text's tools live in the props bar
  const cellEditRef = useRef<CellEdit | null>(null) // Enter removes the input, and its blur must not finish it twice
  const setCellEdit = (v: CellEdit | null) => { cellEditRef.current = v; setCellEditState(v) }

  // Latest props for Fabric/window handlers
  const live = useRef(props)
  live.current = props
  const media = useRef<Media>(props.media) // also updated synchronously when we add media
  media.current = { ...media.current, ...props.media }

  // Mutation bookkeeping
  const muted = useRef(1) // >0: Fabric events are ours (load/undo/batch), don't record; starts muted until loaded
  const history = useRef<{ past: string[]; now: string; future: string[] }>({ past: [], now: '', future: [] })
  const emitTimer = useRef<number | undefined>(undefined)
  const pendingEmit = useRef(false)

  const sceneId = props.scene.id

  function refresh() {
    const fc = fcRef.current
    if (!fc) return
    setObjects(fc.getObjects().filter(o => !o.excludeFromExport) as Obj[])
    const sel = fc.getActiveObjects() as Obj[]
    setActive(sel)
    if (sel[0]?.layer && sel[0].layer !== activeLayerRef.current) setActiveLayer(sel[0].layer)
    force(n => n + 1)
  }

  function emitNow() {
    clearTimeout(emitTimer.current)
    if (!pendingEmit.current || !fcRef.current) return
    pendingEmit.current = false
    live.current.onChange(serialize(fcRef.current, sceneId, layersRef.current, pageRef.current))
  }

  function scheduleEmit() {
    pendingEmit.current = true
    clearTimeout(emitTimer.current)
    emitTimer.current = window.setTimeout(emitNow, 300)
  }

  /** Snapshot for undo, if the scene actually changed */
  function record() {
    const fc = fcRef.current
    if (!fc) return
    const snap = JSON.stringify(serialize(fc, sceneId, layersRef.current, pageRef.current))
    const h = history.current
    if (snap === h.now) return
    h.past.push(h.now)
    if (h.past.length > HISTORY_LIMIT) h.past.shift()
    h.now = snap
    h.future = []
  }

  /** Something changed on the canvas (user action) */
  function changed(opts: { record?: boolean } = {}) {
    refresh()
    if (opts.record !== false) record()
    scheduleEmit()
  }

  /** Run several canvas mutations as one undo step */
  async function batch(fn: () => void | Promise<void>) {
    muted.current++
    try {
      await fn()
    } finally {
      muted.current--
    }
    fcRef.current?.requestRenderAll()
    changed()
  }

  // Restores run strictly one after another: loadFromJSON is async and two
  // overlapping loads (fast Ctrl+Z Ctrl+Z) would interleave objects
  const restoreChain = useRef(Promise.resolve())
  function restore(snap: string) {
    restoreChain.current = restoreChain.current.then(() => doRestore(snap)).catch(e => {
      live.current.onError(`Не удалось отменить: ${(e as Error).message}`)
    })
  }

  async function doRestore(snap: string) {
    const fc = fcRef.current
    if (!fc) return
    muted.current++
    try {
      fc.discardActiveObject()
      const scene = JSON.parse(snap) as Scene
      layersRef.current = scene.layers!
      pageRef.current = pageOf(scene)
      if (!scene.layers!.some(l => l.id === activeLayerRef.current)) setActiveLayer(topEditable(scene.layers!)?.id ?? scene.layers![0].id)
      const objs = await loadInto(fc, scene, mediaResolver(media.current))
      objs.forEach(applyEditorFlags)
      fc.requestRenderAll()
    } finally {
      muted.current--
    }
    refresh()
    scheduleEmit()
  }

  function undo() {
    const h = history.current
    const prev = h.past.pop()
    if (prev === undefined) return
    h.future.push(h.now)
    h.now = prev
    restore(prev)
  }

  function redo() {
    const h = history.current
    const next = h.future.pop()
    if (next === undefined) return
    h.past.push(h.now)
    h.now = next
    restore(next)
  }

  // ---------- mount ----------
  useEffect(() => {
    // Element created here, not in JSX: Fabric wraps it in its own DOM, which
    // must not be shared between StrictMode's double mount.
    const el = document.createElement('canvas')
    hostRef.current!.appendChild(el)
    const fc = new Canvas(el, {
      width: SLIDE_WIDTH, height: SLIDE_HEIGHT, preserveObjectStacking: true, backgroundColor: props.scene.background,
    })
    fcRef.current = fc
    if (import.meta.env.DEV) (window as unknown as { __fc: Canvas }).__fc = fc // for e2e tests
    const abort = new AbortController()

    loadInto(fc, normalizeLayers(props.scene), mediaResolver(media.current), abort.signal).then(objs => {
      if (abort.signal.aborted) return
      objs.forEach(applyEditorFlags)
      fc.requestRenderAll()
      history.current = { past: [], now: JSON.stringify(serialize(fc, sceneId, layersRef.current, pageRef.current)), future: [] }
      muted.current = 0
      refresh()
    }).catch(e => {
      if (abort.signal.aborted) return // unmounted while loading (StrictMode double mount, fast switch)
      muted.current = 0
      live.current.onError(`Слайд не загрузился: ${(e as Error).message}`)
    })

    const onMutate = () => { if (!muted.current) changed() }
    fc.on('object:added', onMutate)
    fc.on('object:removed', onMutate)
    // Sticking while dragging: edges and centers to those of other objects and of the slide (Alt — off)
    let snapTo: { xs: number[]; ys: number[] } | null = null
    const guides = { x: null as number | null, y: null as number | null }
    fc.on('object:moving', e => {
      const t = e.target
      if ((e.e as MouseEvent).altKey) { guides.x = guides.y = null; return }
      if (!snapTo) {
        const moving = new Set<FabricObject>(t instanceof ActiveSelection ? t.getObjects() : [t])
        const xs = [0, SLIDE_WIDTH / 2, SLIDE_WIDTH], ys = [0, SLIDE_HEIGHT / 2, SLIDE_HEIGHT]
        for (const o of fc.getObjects()) {
          if (moving.has(o) || o.excludeFromExport || !o.visible) continue
          const r = o.getBoundingRect()
          xs.push(r.left, r.left + r.width / 2, r.left + r.width)
          ys.push(r.top, r.top + r.height / 2, r.top + r.height)
        }
        snapTo = { xs, ys }
      }
      t.setCoords()
      const r = t.getBoundingRect()
      const near = (own: number[], other: number[]) => {
        let best: { d: number; at: number } | null = null
        for (const a of own) for (const b of other) {
          const d = b - a
          if (Math.abs(d) <= SNAP_PX / fc.getZoom() && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: b }
        }
        return best
      }
      const sx = near([r.left, r.left + r.width / 2, r.left + r.width], snapTo.xs)
      const sy = near([r.top, r.top + r.height / 2, r.top + r.height], snapTo.ys)
      if (sx) t.set({ left: t.left + sx.d })
      if (sy) t.set({ top: t.top + sy.d })
      if (sx || sy) t.setCoords()
      guides.x = sx?.at ?? null
      guides.y = sy?.at ?? null
    })
    const busyTransform = () => setTransforming(true)
    fc.on('object:moving', busyTransform)
    fc.on('object:scaling', busyTransform)
    fc.on('object:rotating', busyTransform)
    fc.on('mouse:up', () => setTransforming(false))
    const endSnap = () => { snapTo = null; if (guides.x !== null || guides.y !== null) { guides.x = guides.y = null; fc.requestRenderAll() } }
    fc.on('mouse:up', endSnap)
    fc.on('after:render', ({ ctx }) => {
      if (guides.x === null && guides.y === null) return
      const z = fc.getZoom()
      ctx.save()
      ctx.strokeStyle = GUIDE_COLOR
      ctx.lineWidth = 1
      ctx.beginPath()
      if (guides.x !== null) { ctx.moveTo(guides.x * z + 0.5, 0); ctx.lineTo(guides.x * z + 0.5, SLIDE_HEIGHT * z) }
      if (guides.y !== null) { ctx.moveTo(0, guides.y * z + 0.5); ctx.lineTo(SLIDE_WIDTH * z, guides.y * z + 0.5) }
      ctx.stroke()
      ctx.restore()
    })

    fc.on('object:modified', e => {
      if (muted.current) return
      const o = e.target as Obj
      if (o?.mark && (Math.abs(o.scaleX) !== 1 || Math.abs(o.scaleY) !== 1)) rebuildMark(o)
      else if (o?.table && (Math.abs(o.scaleX) !== 1 || Math.abs(o.scaleY) !== 1)) rebuildTable(o)
      else if (o?.rich && (Math.abs(o.scaleX) !== 1 || Math.abs(o.scaleY) !== 1)) rebuildRich(o)
      else changed()
    })
    fc.on('mouse:dblclick', e => {
      const o = e.target as Obj | undefined
      if (o?.formula && o.selectable) setFormula({ obj: o, spec: o.formula })
      else if (o?.table && o.selectable) editCellAt(o, e.scenePoint)
      else if (o?.rich && o.selectable) editRich(o)
      else if (o instanceof Textbox && o.selectable) void textToRich(o as Obj)
      else if (o && o.selectable && isPointsFigure(o)) toggleEditPoints(o)
    })
    // vertex handles end when the figure is no longer the one selected
    const endPoints = () => { const o = pointsEditRef.current; if (o && fc.getActiveObject() !== o) toggleEditPoints(o, false) }
    fc.on('selection:updated', endPoints)
    fc.on('selection:cleared', endPoints)
    fc.on('text:changed', () => { if (!muted.current) changed({ record: false }) }) // one undo step per edit session…
    fc.on('text:editing:exited', ({ target }) => {
      // a text left empty (e.g. the «Текст» tool clicked and nothing typed) goes away
      if (!target.text.trim()) { setTimeout(() => { if (fc.getObjects().includes(target)) removeObjects([target]) }); return }
      if (!muted.current) changed() // …recorded when editing ends
    })
    fc.on('before:path:created', e => { const p = e.path as Obj; p.uid = nanoid(); p.layer = targetLayer() })
    fc.on('path:created', e => {
      // Fabric added the drawing on top of everything; put it on top of its layer instead
      const p = e.path as Obj
      muted.current++
      try { fc.moveObjectTo(p, layerTopIndex(p.layer!, p)) } finally { muted.current-- }
      const h = history.current
      h.now = JSON.stringify(serialize(fc, sceneId, layersRef.current, pageRef.current)) // same undo step as the drawing
      refresh()
      scheduleEmit()
    })
    fc.on('selection:created', refresh)
    fc.on('selection:updated', refresh)
    fc.on('selection:cleared', refresh)

    // As wide as the column, but no taller than the window: the slide with its toolbars fits the screen
    const host = hostRef.current!
    const column = host.parentElement!
    const fit = () => {
      const above = host.offsetTop - column.offsetTop // toolbars over the slide
      const maxH = Math.max(320, window.innerHeight - above - 24)
      const w = Math.floor(Math.min(column.clientWidth, (maxH * SLIDE_WIDTH) / SLIDE_HEIGHT))
      host.style.width = w + 'px'
      fitToWidth(fc, w - 2) // minus the host's border
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(column)
    window.addEventListener('resize', fit)

    return () => {
      abort.abort()
      ro.disconnect()
      window.removeEventListener('resize', fit)
      emitNow()
      fcRef.current = null
      fc.dispose().finally(() => { fc.elements?.container?.remove(); el.remove() })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ---------- keyboard & clipboard ----------
  useEffect(() => {
    const isFormTarget = (t: EventTarget | null) =>
      t instanceof HTMLElement && !!t.closest('input, textarea, select, [contenteditable=true]')

    const onKey = (e: KeyboardEvent) => {
      const fc = fcRef.current
      if (!fc || isFormTarget(e.target)) return // includes Fabric's hidden textarea while editing text
      const mod = e.ctrlKey || e.metaKey
      // letters by their place on the keyboard: Ctrl+Z works in the Russian layout too (there e.key is «я»)
      const key = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : e.key.toLowerCase()
      const sel = fc.getActiveObjects() as Obj[]

      if (mod && key === 'z' && !e.shiftKey) { e.preventDefault(); undo() }
      else if (mod && ((key === 'z' && e.shiftKey) || key === 'y')) { e.preventDefault(); redo() }
      else if (mod && key === 'd' && sel.length) { e.preventDefault(); duplicate() }
      else if (mod && key === 'a') { e.preventDefault(); selectAll() }
      else if (mod && key === 'g' && e.shiftKey) { e.preventDefault(); ungroupSelection() }
      else if (mod && key === 'g') { e.preventDefault(); groupSelection() }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && sel.length) { e.preventDefault(); removeObjects(sel) }
      else if (e.key === 'Escape') {
        setDrawingMode(null); setTool(null); cancelCrop()
        if (mergeModeRef.current) { setMergeMode(false); return }
        if (pointsEditRef.current) { toggleEditPoints(pointsEditRef.current, false); return } // first Esc — out of the mode, the table stays selected
        fc.discardActiveObject(); fc.requestRenderAll(); refresh()
      }
      else if (e.key.startsWith('Arrow') && sel.length) {
        e.preventDefault()
        const step = e.shiftKey ? 10 : 1
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
        const target = fc.getActiveObject()!
        target.set({ left: target.left + dx, top: target.top + dy })
        target.setCoords()
        fc.requestRenderAll()
        changed()
      }
    }

    const onCopy = (e: ClipboardEvent, cut: boolean) => {
      const fc = fcRef.current
      if (!fc || isFormTarget(e.target)) return
      const sel = fc.getActiveObjects() as Obj[]
      if (!sel.length) return
      e.preventDefault()
      const id = setClip(serializeSelection(fc), media.current)
      e.clipboardData?.setData(CLIP_MIME, id)
      e.clipboardData?.setData('text/plain', sel.filter(o => o instanceof Textbox).map(o => (o as Textbox).text).join('\n'))
      if (cut) removeObjects(sel)
    }
    const copy = (e: ClipboardEvent) => onCopy(e, false)
    const cut = (e: ClipboardEvent) => onCopy(e, true)

    const onPaste = (e: ClipboardEvent) => {
      if (!fcRef.current || isFormTarget(e.target) || !e.clipboardData) return
      const ours = e.clipboardData.getData(CLIP_MIME)
      const files = Array.from(e.clipboardData.files).filter(f => f.type.startsWith('image/'))
      const text = e.clipboardData.getData('text/plain')
      if (ours && getClip(ours)) { e.preventDefault(); pasteClip(ours) }
      else if (files.length) { e.preventDefault(); addFiles(files) }
      else if (text.trim()) { e.preventDefault(); addText(text.trim()) }
    }

    window.addEventListener('keydown', onKey)
    document.addEventListener('copy', copy)
    document.addEventListener('cut', cut)
    document.addEventListener('paste', onPaste)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('copy', copy)
      document.removeEventListener('cut', cut)
      document.removeEventListener('paste', onPaste)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ---------- operations ----------

  /** Selected objects as scene JSON with absolute coordinates (ActiveSelection makes them group-relative) */
  function serializeSelection(fc: Canvas): SceneObject[] {
    const sel = fc.getActiveObject()
    if (sel instanceof ActiveSelection) {
      const objs = sel.getObjects() as Obj[] // grab first: discarding empties the selection
      fc.discardActiveObject() // returns children to canvas coordinates
      const out = objs.map(toSceneObject)
      fc.setActiveObject(new ActiveSelection(objs, { canvas: fc }))
      fc.requestRenderAll()
      return out
    }
    return sel ? [toSceneObject(sel)] : []
  }

  async function insertObjects(objects: SceneObject[], offset: number) {
    const fc = fcRef.current!
    const fresh = objects.map(o => ({
      ...o, uid: nanoid(), pinned: undefined,
      left: (o.left as number) + offset, top: (o.top as number) + offset,
    }))
    const objs = await enliven(fresh, media.current)
    const fallback = targetLayer()
    await batch(() => {
      fc.discardActiveObject()
      for (const o of objs) {
        // same layer when duplicating within the slide, otherwise the current one
        if (!o.layer || !layerOf(o) || layerOf(o)!.locked) o.layer = fallback
        applyEditorFlags(o)
        fc.insertAt(layerTopIndex(o.layer!), o)
      }
      selectObjects(objs)
    })
  }

  function duplicate() {
    const fc = fcRef.current!
    insertObjects(serializeSelection(fc), PASTE_OFFSET)
  }

  function pasteClip(id: string) {
    const clip = getClip(id)
    if (!clip) return
    // Bring media along (another lesson, or since-deleted object); rename on clash
    const rename: Record<string, string> = {}
    for (const [name, blob] of Object.entries(clip.media)) {
      if (media.current[name] === blob) continue
      const fresh = uniqueName(name, media.current)
      rename[name] = fresh
      addMedia(fresh, blob)
    }
    const objects = mapObjects(clip.objects, o => (o.mediaName && rename[o.mediaName] ? { ...o, mediaName: rename[o.mediaName] } : o))
    insertObjects(objects, PASTE_OFFSET)
  }

  function addMedia(name: string, blob: Blob) {
    media.current = { ...media.current, [name]: blob } // visible before the parent rerenders
    live.current.onAddMedia(name, blob)
  }

  function selectObjects(objs: FabricObject[]) {
    const fc = fcRef.current!
    const selectable = objs.filter(o => o.selectable)
    if (selectable.length === 1) fc.setActiveObject(selectable[0])
    else if (selectable.length > 1) fc.setActiveObject(new ActiveSelection(selectable, { canvas: fc }))
  }

  function selectAll() {
    const fc = fcRef.current!
    fc.discardActiveObject()
    selectObjects(fc.getObjects())
    fc.requestRenderAll()
    refresh()
  }

  function add(obj: Obj, name?: string) {
    const fc = fcRef.current!
    setDrawingMode(null)
    obj.uid = nanoid()
    obj.layer = targetLayer()
    if (name) obj.name = name
    fc.insertAt(layerTopIndex(obj.layer), obj) // → object:added → recorded
    fc.setActiveObject(obj)
    fc.requestRenderAll()
    refresh()
  }

  /** A ready object (drawn mark, polygon) into the target layer; select it unless a tool stays active */
  function addShapeObject(obj: Obj, name?: string, select = true) {
    const fc = fcRef.current!
    obj.uid = nanoid()
    obj.layer = targetLayer()
    if (name) obj.name = name
    applyEditorFlags(obj)
    fc.insertAt(layerTopIndex(obj.layer), obj) // → object:added → recorded
    if (select) fc.setActiveObject(obj)
    fc.requestRenderAll()
    refresh()
  }

  /** Pasted plain text: a rich text field, one paragraph per line */
  function addText(text: string) {
    const esc = (l: string) => l.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') || '<br>'
    const g = buildRich({ ...richStart(), html: text.split(/\r?\n/).map(l => `<div>${esc(l)}</div>`).join(''), w: Math.min(1200, Math.max(RICH_DEFAULT.w, text.length * 14)) }) as Obj
    g.set({ left: SLIDE_WIDTH / 2, top: SLIDE_HEIGHT / 2 })
    add(g)
  }

  const shapeStyle = () => ({ ...shapePaint(), left: SLIDE_WIDTH / 2, top: SLIDE_HEIGHT / 2 })
  const addShape = (k: ShapeKind) => add(buildShape(k, shapeStyle()) as Obj, SHAPES[k].label)
  const addRect = () => add(new Rect({ ...shapeStyle(), width: 320, height: 200, rx: 12, ry: 12 }) as Obj)
  const addEllipse = () => add(new Ellipse({ ...shapeStyle(), rx: 140, ry: 140 }) as Obj)
  const addArrow = () => add(new Polygon(
    [{ x: 0, y: 30 }, { x: 220, y: 30 }, { x: 220, y: 0 }, { x: 300, y: 60 }, { x: 220, y: 120 }, { x: 220, y: 90 }, { x: 0, y: 90 }],
    shapeStyle(),
  ) as Obj, 'Широкая стрелка')

  async function addFiles(files: File[]) {
    const fc = fcRef.current!
    const newSlides: Scene[] = []
    try {
      for (const f of files) {
        if (f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')) {
          setBusy('Читаю PDF…')
          const { pdfPageCount, renderPdfPages } = await import('../pdf') // ~1 MB, load on demand
          const n = await pdfPageCount(f)
          let pages = [1]
          if (n > 1) {
            const answer = prompt(
              `В «${f.name}» ${n} стр.\n\n• номер страницы — вставить её на этот слайд\n• «все» — каждая страница станет отдельным слайдом`,
              'все',
            )
            if (answer === null) continue
            pages = /^\s*в/i.test(answer)
              ? Array.from({ length: n }, (_, i) => i + 1)
              : [Math.min(n, Math.max(1, parseInt(answer, 10) || 1))]
          }
          const stem = f.name.replace(/\.pdf$/i, '')
          const rendered = await renderPdfPages(f, pages, (done) => setBusy(`Страница ${done} из ${pages.length}…`))
          for (let i = 0; i < rendered.length; i++) {
            const png = rendered[i]
            const name = uniqueName(n > 1 ? `${stem} — стр. ${pages[i]}.png` : `${stem}.png`, media.current)
            addMedia(name, png)
            const size = await imageSize(png)
            // First page goes onto this slide if it is empty (or a single page was asked for)
            if (i === 0 && (pages.length === 1 || fc.getObjects().length === 0)) {
              await addImageObject(imageObject(name, size, fc.getObjects().length === 0))
            } else {
              newSlides.push(backgroundSlide(imageObject(name, size, true)))
            }
          }
        } else if (f.name.toLowerCase().endsWith('.chtrn')) {
          setBusy('Читаю доску Chattern…')
          const { chatternSlides } = await import('../chattern')
          const board = await chatternSlides(f)
          for (const [name, blob] of Object.entries(board.media)) if (!media.current[name]) addMedia(name, blob) // name = content hash
          if (!board.slides.length) { live.current.onError(`«${f.name}»: доска пустая`); continue }
          // An empty slide gives its place to the board
          if (fc.getObjects().length === 0 && !newSlides.length) { live.current.onInsertSlides(board.slides, true); return }
          newSlides.push(...board.slides)
        } else if (f.type.startsWith('image/')) {
          setBusy('Добавляю…')
          const name = uniqueName(f.name || 'картинка.png', media.current)
          addMedia(name, f)
          await addImageObject(imageObject(name, await imageSize(f), fc.getObjects().length === 0))
        } else {
          live.current.onError(`«${f.name}»: на слайд можно добавить картинку, PDF или доску Chattern (.chtrn)`)
        }
      }
      if (newSlides.length) live.current.onInsertSlides(newSlides)
    } catch (e) {
      live.current.onError(`Не удалось добавить: ${(e as Error).message}`)
    } finally {
      setBusy(null)
    }
  }

  async function addImageObject(json: SceneObject) {
    // A picture filling an empty slide is its background: the bottom layer
    const bottom = layersRef.current[0]
    const asBackground = !!json.pinned && layersRef.current.length > 1
    const layer = asBackground ? bottom.id : targetLayer()
    const [img] = await enliven([{ ...json, layer, pinned: asBackground && bottom.locked ? undefined : json.pinned }], media.current)
    applyEditorFlags(img)
    const fc = fcRef.current!
    setDrawingMode(null)
    fc.insertAt(layerTopIndex(layer), img)
    if (img.selectable) fc.setActiveObject(img)
    fc.requestRenderAll()
    refresh()
  }

  /** A typed formula onto the slide: a new picture in the middle, or in place of the one being changed */
  async function applyFormula(target: Obj | null, spec: FormulaSpec, r: RenderedFormula) {
    setFormula(null)
    const { formulaMediaName } = await import('./formula')
    const name = await formulaMediaName(r.svg)
    if (!media.current[name]) addMedia(name, new Blob([r.svg], { type: 'image/svg+xml' }))
    const fc = fcRef.current!
    if (!target || !fc.getObjects().includes(target)) {
      await addImageObject({
        type: 'Image', uid: nanoid(), mediaName: name, formula: spec,
        originX: 'center', originY: 'center', left: SLIDE_WIDTH / 2, top: SLIDE_HEIGHT / 2, width: r.width, height: r.height,
      })
      return
    }
    // same place, size of the letters, layer and flags; only the picture changes
    const [img] = await enliven([{ ...toSceneObject(target), mediaName: name, formula: spec, width: r.width, height: r.height, cropX: 0, cropY: 0 }], media.current)
    applyEditorFlags(img)
    await batch(() => {
      const i = fc.getObjects().indexOf(target)
      fc.remove(target)
      fc.insertAt(i, img)
    })
    fc.setActiveObject(img)
    refresh()
  }

  /**
   * Letters at the corners of a figure, outside, as in textbooks (A lower left, then clockwise).
   * Plain texts: edit, move, recolor as usual. Pressed again (figure stretched, turned) —
   * its letters are put back at the corners, keeping what they say.
   */
  function labelVertices(fig: Obj) {
    const fc = fcRef.current!
    const v = figureVertices(fig)
    if (!v) return
    const SIZE = 40
    const places = labelPlaces(v, SIZE * 0.7)
    const order = letteringOrder(v)
    const box = fig.getBoundingRect()
    const near = (o: FabricObject) => {
      const c = o.getCenterPoint()
      return c.x > box.left - 150 && c.x < box.left + box.width + 150 && c.y > box.top - 150 && c.y < box.top + box.height + 150
    }
    const all = fc.getObjects() as Obj[]
    const old = (fig.vertexLabels ?? []).map(uid => all.find(o => o.uid === uid)).filter((o): o is Obj => o instanceof Textbox && near(o))
    const layerOk = layersRef.current.find(l => l.id === fig.layer && !l.locked && !l.editorHidden)
    const layer = layerOk ? fig.layer! : targetLayer()
    batch(() => {
      let labels: Obj[]
      if (old.length === v.length) {
        labels = old
      } else {
        old.forEach(o => fc.remove(o))
        // next letters not yet used on this slide by single-letter texts
        const used = new Set(all.filter(o => o instanceof Textbox).map(o => (o as unknown as Textbox).text.trim()))
        const free = [...'ABCDEFGHKLMNOPQRSTUVWXYZ'].filter(l => !used.has(l))
        labels = v.map((_, k) => {
          const t = new Textbox(free[k] ?? '?', {
            width: SIZE * 1.6, fontSize: SIZE, fontFamily: 'serif', fontStyle: 'italic', fill: '#1a1a1a', textAlign: 'center',
            originX: 'center', originY: 'center',
          }) as Obj
          t.uid = nanoid()
          t.layer = layer
          applyEditorFlags(t)
          fc.insertAt(layerTopIndex(layer), t)
          return t
        })
      }
      order.forEach((vi, k) => { labels[k].set({ left: places[vi].x, top: places[vi].y }); labels[k].setCoords() })
      fig.vertexLabels = labels.map(o => o.uid!)
      fc.discardActiveObject()
      selectObjects([fig, ...labels])
    }).then(refresh)
  }

  /** Several objects — to each other; one — on the slide. Spreading keeps the outermost two in place. */
  function align(how: AlignHow) {
    const fc = fcRef.current!
    const sel = fc.getActiveObjects() as Obj[]
    if (!sel.length) return
    batch(() => {
      fc.discardActiveObject() // children get their slide positions back
      sel.forEach(o => o.setCoords())
      const rects = sel.map(o => o.getBoundingRect())
      const L = sel.length > 1 ? Math.min(...rects.map(r => r.left)) : 0
      const T = sel.length > 1 ? Math.min(...rects.map(r => r.top)) : 0
      const R = sel.length > 1 ? Math.max(...rects.map(r => r.left + r.width)) : SLIDE_WIDTH
      const B = sel.length > 1 ? Math.max(...rects.map(r => r.top + r.height)) : SLIDE_HEIGHT
      const shift = (o: Obj, dx: number, dy: number) => { o.set({ left: o.left + dx, top: o.top + dy }); o.setCoords() }
      if (how === 'hspread' || how === 'vspread') {
        const h = how === 'hspread'
        const idx = sel.map((_, i) => i).sort((a, b) => (h ? rects[a].left - rects[b].left : rects[a].top - rects[b].top))
        const size = (i: number) => (h ? rects[i].width : rects[i].height)
        const gap = ((h ? R - L : B - T) - idx.reduce((sum, i) => sum + size(i), 0)) / (idx.length - 1)
        let at = h ? L : T
        for (const i of idx) {
          shift(sel[i], h ? at - rects[i].left : 0, h ? 0 : at - rects[i].top)
          at += size(i) + gap
        }
      } else {
        sel.forEach((o, i) => {
          const r = rects[i]
          const dx = how === 'left' ? L - r.left : how === 'right' ? R - (r.left + r.width) : how === 'hcenter' ? (L + R) / 2 - (r.left + r.width / 2) : 0
          const dy = how === 'top' ? T - r.top : how === 'bottom' ? B - (r.top + r.height) : how === 'vcenter' ? (T + B) / 2 - (r.top + r.height / 2) : 0
          shift(o, dx, dy)
        })
      }
      if (sel.length > 1) selectObjects(sel)
      else fc.setActiveObject(sel[0])
    }).then(refresh)
  }

  function removeObjects(objs: FabricObject[]) {
    const fc = fcRef.current!
    batch(() => {
      fc.discardActiveObject()
      fc.remove(...objs)
    })
  }

  /** Mirrored left to right; letters among figures stay readable (mirror.ts) */
  function flipSelection() {
    const fc = fcRef.current!
    const sel = fc.getActiveObjects() as Obj[]
    if (!sel.length) return
    const cx = fc.getActiveObject()!.getCenterPoint().x
    batch(() => {
      fc.discardActiveObject() // children back to slide coordinates
      mirror(sel, cx)
      selectObjects(sel)
    })
  }

  /** Selected objects → one group, at the place (z-order) of the lowest of them */
  function groupSelection() {
    const fc = fcRef.current!
    const order = fc.getObjects()
    const sel = (fc.getActiveObjects() as Obj[]).slice().sort((a, b) => order.indexOf(a) - order.indexOf(b))
    if (sel.length < 2) return
    batch(() => {
      const index = order.indexOf(sel[0])
      fc.discardActiveObject() // children back to canvas coordinates
      fc.remove(...sel)
      const all = (f: 'studentHidden' | 'studentDraggable') => sel.every(o => o[f]) || undefined
      const flags = { studentHidden: all('studentHidden'), studentDraggable: all('studentDraggable') }
      for (const o of sel) { o.studentHidden = undefined; o.studentDraggable = undefined; o.pinned = undefined; applyEditorFlags(o) }
      const g = new Group(sel) as Obj
      Object.assign(g, { uid: nanoid(), layer: sel[0].layer }, flags)
      applyEditorFlags(g)
      fc.insertAt(index, g)
      fc.setActiveObject(g)
    })
  }

  /** Group → its objects, in place; they inherit the group's flags */
  function ungroupSelection() {
    const fc = fcRef.current!
    const g = fc.getActiveObject()
    if (!(g instanceof Group) || g instanceof ActiveSelection || (g as Obj).rich || (g as Obj).table) return // a text or a table stays whole
    batch(() => {
      const index = fc.getObjects().indexOf(g)
      fc.discardActiveObject()
      const items = g.removeAll() as Obj[] // applies the group's transform: absolute coordinates
      fc.remove(g)
      for (const o of items) {
        o.layer = (g as Obj).layer
        if ((g as Obj).studentHidden) o.studentHidden = true
        if ((g as Obj).studentDraggable) o.studentDraggable = true
        applyEditorFlags(o)
      }
      fc.insertAt(index, ...items)
      selectObjects(items)
    })
    // a table stretched together with its group is redrawn at its new size: cells editable, lines draggable again
    for (const o of fc.getObjects() as Obj[]) if (o.table && (Math.abs(o.scaleX - 1) > 1e-3 || Math.abs(o.scaleY - 1) > 1e-3)) void rebuildTable(o)
    for (const o of fc.getObjects() as Obj[]) if (o.rich && (Math.abs(o.scaleX - 1) > 1e-3 || Math.abs(o.scaleY - 1) > 1e-3)) void rebuildRich(o)
  }

  function select(obj: Obj) {
    const fc = fcRef.current!
    if (!obj.selectable) return
    setDrawingMode(null)
    fc.setActiveObject(obj)
    fc.requestRenderAll()
    refresh()
  }

  /** Z-order: one step up/down, or to the very top/bottom */
  function move(obj: Obj, to: 'up' | 'down' | 'top' | 'bottom') {
    // Within the object's layer: layers decide what is above what
    const fc = fcRef.current!
    const all = fc.getObjects()
    const mates = all.filter(o => (o as Obj).layer === obj.layer)
    const i = mates.indexOf(obj)
    const j = to === 'up' ? i + 1 : to === 'down' ? i - 1 : to === 'top' ? mates.length - 1 : 0
    if (j < 0 || j >= mates.length || j === i) return
    fc.moveObjectTo(obj, all.indexOf(mates[j]))
    fc.requestRenderAll()
    changed()
  }

  // ---------- layers ----------

  function layerOf(o: Obj): SlideLayer | undefined {
    return layersRef.current.find(l => l.id === o.layer)
  }

  /** Canvas index right above the last object of the layer (`except` — an object being moved) */
  function layerTopIndex(layerId: string, except?: FabricObject): number {
    const order = new Map(layersRef.current.map((l, i) => [l.id, i]))
    const k = order.get(layerId) ?? Infinity
    const all = fcRef.current!.getObjects().filter(o => o !== except)
    let at = 0
    all.forEach((o, i) => { if ((order.get((o as Obj).layer ?? '') ?? Infinity) <= k) at = i + 1 })
    return at
  }

  /** Layer new objects go to: the active one if it can be edited, otherwise the top editable one (created if none) */
  function targetLayer(): string {
    const ls = layersRef.current
    const act = ls.find(l => l.id === activeLayerRef.current)
    if (act && !act.locked && !act.editorHidden) return act.id
    let t = topEditable(ls)
    if (!t) {
      t = { id: 'L' + nanoid(), name: nextLayerName(ls) }
      layersRef.current = [...ls, t]
    }
    activeLayerRef.current = t.id
    setActiveLayer(t.id)
    return t.id
  }

  /** Objects sorted by layer again (after layers were reordered) */
  function resort() {
    const fc = fcRef.current!
    const order = new Map(layersRef.current.map((l, i) => [l.id, i]))
    const sorted = fc.getObjects().map((o, i) => ({ o, i }))
      .sort((a, b) => (order.get((a.o as Obj).layer ?? '') ?? 0) - (order.get((b.o as Obj).layer ?? '') ?? 0) || a.i - b.i)
    sorted.forEach(({ o }, i) => fc.moveObjectTo(o, i))
  }

  function setLayers(next: SlideLayer[]) {
    layersRef.current = next
    const fc = fcRef.current!
    batch(() => {
      resort()
      for (const o of fc.getObjects() as Obj[]) applyEditorFlags(o)
      const sel = fc.getActiveObjects()
      if (sel.some(o => !o.selectable || !o.visible)) fc.discardActiveObject()
    })
  }

  function addLayer() {
    const ls = layersRef.current
    const fresh: SlideLayer = { id: 'L' + nanoid(), name: nextLayerName(ls) }
    const at = Math.max(0, ls.findIndex(l => l.id === activeLayer)) + 1
    setLayers([...ls.slice(0, at), fresh, ...ls.slice(at)])
    setActiveLayer(fresh.id)
    setRenaming(fresh.id)
  }

  function patchLayer(id: string, patch: Partial<SlideLayer>) {
    setLayers(layersRef.current.map(l => (l.id === id ? { ...l, ...patch } : l)))
  }

  /** dir +1 — up (drawn above), -1 — down */
  function moveLayer(id: string, dir: 1 | -1) {
    const ls = [...layersRef.current]
    const i = ls.findIndex(l => l.id === id)
    const j = i + dir
    if (i < 0 || j < 0 || j >= ls.length) return
    ;[ls[i], ls[j]] = [ls[j], ls[i]]
    setLayers(ls)
  }

  function deleteLayer(id: string) {
    const ls = layersRef.current
    if (ls.length < 2) return
    const l = ls.find(x => x.id === id)!
    const fc = fcRef.current!
    const inside = fc.getObjects().filter(o => (o as Obj).layer === id)
    if (inside.length && !confirm(`Удалить слой «${l.name}» вместе с объектами (${inside.length})?`)) return
    layersRef.current = ls.filter(x => x.id !== id)
    if (activeLayer === id) setActiveLayer(topEditable(layersRef.current)?.id ?? layersRef.current[0].id)
    batch(() => { fc.discardActiveObject(); if (inside.length) fc.remove(...inside) })
  }

  /** Move objects to another layer (on top of it) */
  function toLayer(objs: Obj[], id: string) {
    const fc = fcRef.current!
    batch(() => {
      fc.discardActiveObject()
      for (const o of objs) {
        o.layer = id
        fc.moveObjectTo(o, layerTopIndex(id, o))
        applyEditorFlags(o)
      }
      selectObjects(objs)
    })
    setActiveLayer(id)
  }

  /** Editor-side interactivity derived from our flags and the object's layer */
  function applyEditorFlags(o: Obj) {
    const l = layerOf(o)
    const shown = !l?.editorHidden
    const locked = !!o.pinned || !!l?.locked || !shown
    o.set({ visible: shown, selectable: !locked, evented: !locked, hoverCursor: locked ? 'default' : 'move' })
    if (isLineMark(o)) o.padding = LINE_HIT // a thin line is easy to catch
    if (o.rich) o.setControlsVisibility({ tl: false, tr: false, bl: false, br: false, mt: false, mb: false }) // only the width; letters keep their size
    if (o instanceof Textbox) o.editable = false // an old plain text: double click turns it into a rich one
  }

  /** Everything not selected becomes selected (and vice versa); pinned objects stay out */
  function invertSelection() {
    const fc = fcRef.current!
    const sel = new Set(fc.getActiveObjects())
    fc.discardActiveObject()
    selectObjects(fc.getObjects().filter(o => !sel.has(o)))
    fc.requestRenderAll()
    refresh()
  }

  function toggle(obj: Obj, key: 'pinned' | 'studentHidden' | 'studentDraggable') {
    const fc = fcRef.current!
    obj[key] = !obj[key]
    if (key === 'pinned' && obj.pinned) { obj.studentDraggable = false; fc.discardActiveObject() }
    if (key === 'studentDraggable' && obj.studentDraggable) obj.pinned = false
    applyEditorFlags(obj)
    fc.requestRenderAll()
    changed()
  }

  function setProp(obj: FabricObject, patch: Record<string, unknown>) {
    obj.set(patch)
    obj.setCoords()
    fcRef.current!.requestRenderAll()
    changed()
  }

  /** Background color and ruling of the slide */
  function setPage(patch: Partial<Page>) {
    const fc = fcRef.current!
    const p = { ...pageRef.current, ...patch }
    pageRef.current = p
    applyPaper(fc, p.background, p.paper, p.paperColor)
    fc.requestRenderAll()
    changed()
  }

  function setDrawingMode(kind: null | 'pencil' | 'marker') {
    const fc = fcRef.current
    if (!fc) return
    fc.isDrawingMode = !!kind
    if (kind) {
      setTool(null)
      fc.discardActiveObject()
      const b = new PencilBrush(fc)
      b.straightLineKey = 'shiftKey'
      fc.freeDrawingBrush = b
      applyBrush(kind, brushesRef.current[kind])
    }
    setDrawing(kind)
  }
  function applyBrush(kind: 'pencil' | 'marker', st: { color: string; width: number }) {
    const b = fcRef.current?.freeDrawingBrush
    if (!b) return
    b.color = kind === 'marker' ? withAlpha(st.color, 0.4) : st.color
    b.width = st.width
    ;(b as PencilBrush & { strokeLineCap: CanvasLineCap }).strokeLineCap = kind === 'marker' ? 'butt' : 'round'
  }
  const brushesRef = useRef(brushes)
  brushesRef.current = brushes
  useEffect(() => { if (drawing) applyBrush(drawing, brushes[drawing]) }, [brushes, drawing])

  // ---------- pipette ----------

  /** Our own pipette on the slide: left click takes the color, right click or Esc cancels */
  const pick: PickColor = async () => {
    setDrawingMode(null)
    return new Promise(resolve => {
      pipetteDone.current?.(null)
      pipetteDone.current = resolve
      setTool('pipette')
    })
  }

  // ---------- drawn-by-drag tools ----------

  function startTool(t: MarkKind | 'polygon' | 'triangle3' | 'iso3' | 'eraser' | 'broom' | 'text' | FigureTool) {
    setDrawingMode(null)
    cancelCrop()
    fcRef.current?.discardActiveObject()
    setTool(cur => (cur === t ? null : t))
  }

  // Mouse handling while a tool is active: Fabric's own selection is off meanwhile
  useEffect(() => {
    const fc = fcRef.current
    if (!fc || !tool) return
    fc.selection = false
    fc.skipTargetFind = true
    fc.defaultCursor = tool === 'text' ? 'text' : tool === 'eraser' || tool === 'broom' ? 'cell' : 'crosshair'
    fc.discardActiveObject()
    fc.requestRenderAll()

    let start: Point | null = null
    let preview: FabricObject | null = null
    const points: Point[] = []
    // eraser: objects touched while the button is down, with their opacity — all go at once (one undo step)
    let erasing = false
    const erased = new Map<FabricObject, number>()
    const eraseAt = (e: TPointerEventInfo) => {
      for (const o of [...fc.getObjects()].reverse()) {
        if (erased.has(o) || o.excludeFromExport || !o.visible || !o.selectable || !o.evented) continue
        if (!o.containsPoint(e.scenePoint) || fc.isTargetTransparent(o, e.viewportPoint.x, e.viewportPoint.y)) continue
        erased.set(o, o.opacity)
        o.set({ opacity: 0.15 })
        fc.requestRenderAll()
        break // the topmost one under the pointer
      }
    }

    // Partial eraser: the stroke becomes an inverted mask on every object it crossed
    let rubPts: Point[] | null = null
    const showRub = () => {
      const pts = rubPts!.length > 1 ? rubPts! : [rubPts![0], rubPts![0].add(new Point(0.01, 0))]
      const line = new Polyline(pts.map(q => ({ x: q.x, y: q.y })), {
        fill: '', stroke: '#9ca3af', strokeWidth: eraserSizeRef.current, strokeLineCap: 'round', strokeLineJoin: 'round',
      })
      showPreview(line)
    }
    const rubOut = (pts: Point[], w: number) => {
      const xs = pts.map(q => q.x), ys = pts.map(q => q.y)
      const box = { l: Math.min(...xs) - w / 2, t: Math.min(...ys) - w / 2, r: Math.max(...xs) + w / 2, b: Math.max(...ys) + w / 2 }
      const hit = fc.getObjects().filter(o => {
        if (o.excludeFromExport || !o.visible || !o.selectable || !o.evented) return false
        const r = o.getBoundingRect()
        return r.left < box.r && r.left + r.width > box.l && r.top < box.b && r.top + r.height > box.t
      })
      if (!hit.length) return
      batch(() => { for (const o of hit) eraseFrom(o, pts, w) })
    }

    const showPreview = (o: FabricObject | null) => {
      muted.current++
      try {
        if (preview) fc.remove(preview)
        preview = o
        if (o) { o.set({ excludeFromExport: true, evented: false, selectable: false, opacity: 0.6 }); fc.add(o) }
      } finally { muted.current-- }
      fc.requestRenderAll()
    }

    const colorAt = (e: TPointerEventInfo) => {
      const r = fc.getRetinaScaling()
      const px = fc.getContext().getImageData(Math.round(e.viewportPoint.x * r), Math.round(e.viewportPoint.y * r), 1, 1).data
      return '#' + [px[0], px[1], px[2]].map(n => n.toString(16).padStart(2, '0')).join('')
    }
    const pickPixel = (e: TPointerEventInfo) => {
      if ((e.e as MouseEvent).button) return // only the left button takes a color
      pipetteDone.current?.(colorAt(e))
      pipetteDone.current = null
      setTool(null)
    }
    // pipette: a loupe of LOUPE×LOUPE enlarged pixels around the pointer (the middle one is taken); right click anywhere cancels
    const LOUPE = 9, CELL = 12
    const swatch = tool === 'pipette' ? document.createElement('canvas') : null
    const showLoupe = (e: TPointerEventInfo) => {
      if (!swatch) return
      const r = fc.getRetinaScaling()
      const cx = Math.round(e.viewportPoint.x * r), cy = Math.round(e.viewportPoint.y * r), half = (LOUPE - 1) / 2
      const src = fc.getContext()
      const w = src.canvas.width, h = src.canvas.height
      const ctx = swatch.getContext('2d')!
      ctx.fillStyle = '#e5e7eb'
      ctx.fillRect(0, 0, swatch.width, swatch.height)
      const x0 = Math.max(0, cx - half), y0 = Math.max(0, cy - half)
      const x1 = Math.min(w, cx + half + 1), y1 = Math.min(h, cy + half + 1)
      if (x1 > x0 && y1 > y0) {
        const px = src.getImageData(x0, y0, x1 - x0, y1 - y0).data
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
          const k = ((y - y0) * (x1 - x0) + (x - x0)) * 4
          ctx.fillStyle = `rgb(${px[k]},${px[k + 1]},${px[k + 2]})`
          ctx.fillRect((x - cx + half) * CELL, (y - cy + half) * CELL, CELL, CELL)
        }
      }
      ctx.strokeStyle = 'rgba(0,0,0,.12)'
      ctx.lineWidth = 1
      for (let i = 1; i < LOUPE; i++) {
        ctx.beginPath(); ctx.moveTo(i * CELL + 0.5, 0); ctx.lineTo(i * CELL + 0.5, LOUPE * CELL); ctx.stroke()
        ctx.beginPath(); ctx.moveTo(0, i * CELL + 0.5); ctx.lineTo(LOUPE * CELL, i * CELL + 0.5); ctx.stroke()
      }
      ctx.lineWidth = 2
      ctx.strokeStyle = '#fff'; ctx.strokeRect(half * CELL + 1, half * CELL + 1, CELL - 2, CELL - 2)
      ctx.strokeStyle = '#111'; ctx.strokeRect(half * CELL - 1, half * CELL - 1, CELL + 2, CELL + 2)
      const hex = colorAt(e)
      ctx.fillStyle = '#fff'; ctx.fillRect(0, LOUPE * CELL, swatch.width, 18)
      ctx.fillStyle = hex; ctx.fillRect(3, LOUPE * CELL + 3, 12, 12)
      ctx.fillStyle = '#111'; ctx.font = '12px monospace'; ctx.textBaseline = 'middle'; ctx.fillText(hex, 20, LOUPE * CELL + 10)
      const me = e.e as MouseEvent
      // beside the pointer, but inside the window
      const left = me.clientX + 18 + swatch.width > window.innerWidth ? me.clientX - 18 - swatch.width : me.clientX + 18
      const top = me.clientY + 18 + swatch.height > window.innerHeight ? me.clientY - 18 - swatch.height : me.clientY + 18
      Object.assign(swatch.style, { display: 'block', left: `${left}px`, top: `${top}px` })
    }
    if (swatch) {
      swatch.dataset.testid = 'pipette-swatch'
      swatch.width = LOUPE * CELL
      swatch.height = LOUPE * CELL + 18
      Object.assign(swatch.style, { position: 'fixed', border: '1px solid #6b7280', boxShadow: '0 2px 8px rgba(0,0,0,.25)', pointerEvents: 'none', zIndex: '100', display: 'none', imageRendering: 'pixelated' })
      document.body.appendChild(swatch)
    }
    const cancelPipette = (e: MouseEvent) => {
      e.preventDefault()
      pipetteDone.current?.(null)
      pipetteDone.current = null
      setTool(null)
    }
    if (swatch) window.addEventListener('contextmenu', cancelPipette, true)

    const finishPolygon = () => {
      showPreview(null)
      // a double click adds its point twice: drop vertices that repeat the previous one
      const vs = points.filter((p, i) => i === 0 || Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y) > 4)
      if (vs.length >= 3) addShapeObject(new Polygon(vs.map(p => ({ x: p.x, y: p.y })), shapePaint()) as Obj, vs.length === 3 ? 'Треугольник' : 'Многоугольник')
      points.length = 0
      setTool(null)
    }

    /** What a click at p would mark: the nearest vertex (angles) or side (ticks) of a figure under it */
    const figureMark = (p: Point): FabricObject | null => {
      let best: { d: number; make: () => FabricObject } | null = null
      const paint = markStyleRef.current
      const n = markCountRef.current
      for (const o of fc.getObjects()) {
        if (o.excludeFromExport || !o.visible) continue
        if (tool === 'angleMark') {
          const v = figureVertices(o)
          v?.forEach((q, i) => {
            const d = Math.hypot(p.x - q.x, p.y - q.y)
            if (d < VERTEX_PICK && (!best || d < best.d)) best = { d, make: () => angleMark(v, i, n, paint) }
          })
        } else {
          for (const [a, b] of segmentsOf(o)) {
            const d = distToSegment(p, a, b)
            if (d < VERTEX_PICK / 2 && (!best || d < best.d)) best = { d, make: () => ticksMark(a, b, n, paint) }
          }
        }
      }
      return best ? (best as { make: () => FabricObject }).make() : null
    }

    const down = (e: TPointerEventInfo) => {
      if (tool === 'pipette') { pickPixel(e); return }
      if (tool === 'text') {
        setTool(null)
        e.e.preventDefault() // the press must not take the focus from the text field that opens now
        void addRich(e.scenePoint)
        return
      }
      if (tool === 'broom') { erasing = true; eraseAt(e); return }
      if (tool === 'eraser') { rubPts = [e.scenePoint]; showRub(); return }
      if (isFigureTool(tool)) {
        const o = figureMark(e.scenePoint) as Obj | null
        if (o) { showPreview(null); addShapeObject(o, undefined, false) }
        return
      }
      const p = e.scenePoint
      if (tool === 'iso3') {
        if (!points.length) { points.push(p); return }
        if (Math.hypot(p.x - points[0].x, p.y - points[0].y) < 10 || Math.abs(p.x - points[0].x) < 5) return
        const o = new Polygon(isoscelesFrom(points[0], p).map(q => ({ x: q.x, y: q.y })), shapePaint()) as Obj
        o.triKind = 'iso'
        showPreview(null)
        points.length = 0
        setTool(null)
        addShapeObject(o, 'Равнобедренный треугольник')
        return
      }
      if (tool === 'triangle3') {
        if (points.length && Math.hypot(p.x - points[points.length - 1].x, p.y - points[points.length - 1].y) < 6) return // same point twice
        points.push(p)
        if (points.length === 3) finishPolygon()
        else showPreview(new Polyline([...points, p].map(q => ({ x: q.x, y: q.y })), { ...shapePaint(), fill: 'transparent' }))
        return
      }
      if (tool === 'polygon') {
        if (points.length >= 3 && Math.hypot(p.x - points[0].x, p.y - points[0].y) < 14) { finishPolygon(); return }
        points.push(p)
        showPreview(new Polyline([...points, p].map(q => ({ x: q.x, y: q.y })), { ...shapePaint(), fill: 'transparent' }))
        return
      }
      start = p
    }
    const move = (e: TPointerEventInfo) => {
      if (swatch) { showLoupe(e); return }
      if (tool === 'broom') { if (erasing) eraseAt(e); return }
      if (tool === 'eraser') { if (rubPts) { rubPts.push(e.scenePoint); showRub() } return }
      if (isFigureTool(tool)) { showPreview(figureMark(e.scenePoint)); return }
      if (tool === 'iso3' && points.length) {
        showPreview(new Polygon(isoscelesFrom(points[0], e.scenePoint).map(q => ({ x: q.x, y: q.y })), shapePaint()))
        return
      }
      if (tool === 'triangle3' && points.length) {
        const pts = [...points, e.scenePoint].map(q => ({ x: q.x, y: q.y }))
        showPreview(pts.length === 3 ? new Polygon(pts, shapePaint()) : new Polyline(pts, { ...shapePaint(), fill: 'transparent' }))
        return
      }
      if (tool === 'polygon' && points.length) {
        showPreview(new Polyline([...points, e.scenePoint].map(q => ({ x: q.x, y: q.y })), { ...shapePaint(), fill: 'transparent' }))
        return
      }
      if (!start || tool === 'pipette' || tool === 'polygon' || tool === 'triangle3' || tool === 'iso3' || tool === 'text' || isFigureTool(tool)) return
      showPreview(dragMark(tool, start, e.scenePoint, (e.e as MouseEvent).shiftKey))
    }
    const up = (e: TPointerEventInfo) => {
      if (tool === 'eraser') {
        const pts = rubPts
        rubPts = null
        showPreview(null)
        if (pts) rubOut(pts, eraserSizeRef.current)
        return
      }
      if (tool === 'broom') {
        erasing = false
        const objs = [...erased.keys()]
        erased.forEach((op, o) => o.set({ opacity: op }))
        erased.clear()
        if (objs.length) removeObjects(objs)
        return
      }
      if (!start || tool === 'pipette' || tool === 'polygon' || tool === 'triangle3' || tool === 'iso3' || tool === 'text' || isFigureTool(tool)) return
      const end = e.scenePoint
      const s0 = start
      start = null
      showPreview(null)
      if (Math.hypot(end.x - s0.x, end.y - s0.y) < 6) return // a click, not a drag
      const o = dragMark(tool, s0, end, (e.e as MouseEvent).shiftKey) as Obj
      addShapeObject(o, MARKS[tool as MarkKind].label, false)
    }
    const dbl = () => { if (tool === 'polygon') finishPolygon() }
    const key = (e: KeyboardEvent) => { if (tool === 'polygon' && e.key === 'Enter') finishPolygon() }

    fc.on('mouse:down', down)
    fc.on('mouse:move', move)
    fc.on('mouse:up', up)
    fc.on('mouse:dblclick', dbl)
    window.addEventListener('keydown', key)
    return () => {
      fc.off('mouse:down', down)
      fc.off('mouse:move', move)
      fc.off('mouse:up', up)
      fc.off('mouse:dblclick', dbl)
      window.removeEventListener('keydown', key)
      showPreview(null)
      erased.forEach((op, o) => o.set({ opacity: op }))
      fc.selection = true
      fc.skipTargetFind = false
      fc.defaultCursor = 'default'
      if (tool === 'pipette') { pipetteDone.current?.(null); pipetteDone.current = null }
      swatch?.remove()
      window.removeEventListener('contextmenu', cancelPipette, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool])

  /** The mark for a drag from a to b */
  function dragMark(kind: MarkKind, a: Point, b: Point, shift: boolean): FabricObject {
    const info = MARKS[kind]
    const st = markStyleRef.current
    if (info.drag === 'line') {
      let ang = Math.atan2(b.y - a.y, b.x - a.x)
      if (shift) ang = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12)
      const len = Math.hypot(b.x - a.x, b.y - a.y)
      const o = buildMark(kind, len, 0, st)
      o.set({ left: a.x + Math.cos(ang) * len / 2, top: a.y + Math.sin(ang) * len / 2, angle: ang * 180 / Math.PI })
      return o
    }
    if (info.drag === 'box') {
      const w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y)
      const o = buildMark(kind, w, h, st)
      o.set({ left: (a.x + b.x) / 2, top: (a.y + b.y) / 2 })
      return o
    }
    const w = Math.abs(b.x - a.x)
    const h = markHeight(kind, w)
    const o = buildMark(kind, w, h, st)
    const sw = st.strokeWidth
    const dy = info.place === 'above' ? -(h + sw) / 2 : info.place === 'below' ? (h + sw) / 2 : 0
    o.set({ left: (a.x + b.x) / 2, top: a.y + dy })
    return o
  }
  const markStyleRef = useRef(markStyle)
  markStyleRef.current = markStyle

  /** A resized mark is redrawn at its new size (a wavy line stays wavy instead of stretching) */
  // ---------- rich text ----------

  /** The «Текст» tool: an empty text field whose top-left is where the click was, opened for typing */
  async function addRich(at: Point) {
    const g = buildRich({ html: '', ...richStart() }) as Obj
    g.setPositionByOrigin(at, 'left', 'top')
    add(g)
    editRich(g, true)
  }

  /** Rebuilt from its recipe (+ patch); stretched sideways — a new width, letters as they were. The top-left stays. */
  function rebuildRich(o: Obj, patch: Partial<RichSpec> = {}): Promise<Obj> {
    const fc = fcRef.current!
    if (!fc.getObjects().includes(o)) return Promise.resolve(o)
    const r = o.rich!
    const spec: RichSpec = { ...r, w: Math.max(60, r.w * Math.abs(o.scaleX)), ...patch }
    if (['size', 'color', 'bg', 'bgAlpha'].some(k => k in patch)) rememberRichLook(spec) // the next text starts like this one
    const fresh = buildRich(spec) as Obj
    const tl = o.translateToOriginPoint(o.getCenterPoint(), 'left', 'top')
    fresh.set({ angle: o.angle, opacity: o.opacity })
    fresh.setPositionByOrigin(tl, 'left', 'top')
    Object.assign(fresh, { uid: o.uid, layer: o.layer, name: o.name, pinned: o.pinned, studentHidden: o.studentHidden, studentDraggable: o.studentDraggable, clipPath: o.clipPath })
    return batch(() => {
      const i = fc.getObjects().indexOf(o)
      fc.discardActiveObject()
      fc.remove(o)
      applyEditorFlags(fresh)
      fc.insertAt(i, fresh)
      fc.setActiveObject(fresh)
    }).then(() => { refresh(); return fresh })
  }

  /** Open the text field over the object (the object hides meanwhile) */
  /** Where the text field goes on screen: over the object's text column */
  function richPlace(o: Obj) {
    const fc = fcRef.current!
    const tl = util.transformPoint(new Point(richOrigin(o as unknown as Group)), o.calcTransformMatrix())
    const r = fc.upperCanvasEl.getBoundingClientRect()
    const z = fc.getZoom()
    return { left: r.left + tl.x * z, top: r.top + tl.y * z, scale: z * Math.abs(o.scaleX) }
  }

  function editRich(o: Obj, fresh = false) {
    const fc = fcRef.current!
    muted.current++
    try { o.set({ visible: false }) } finally { muted.current-- }
    fc.discardActiveObject()
    fc.requestRenderAll()
    setRichEdit({ obj: o, ...richPlace(o), fresh })
  }

  async function finishRich(html: string, look: { bg?: string; bgAlpha?: number } = {}) {
    const ed = richEdit
    if (!ed) return
    setRichEdit(null)
    const o = ed.obj
    muted.current++
    try { o.set({ visible: true }) } finally { muted.current-- }
    applyEditorFlags(o)
    if (richEmpty(html)) { removeObjects([o]); return }
    const r = o.rich!
    if (html === r.html && look.bg === r.bg && look.bgAlpha === r.bgAlpha && !ed.fresh) { fcRef.current!.setActiveObject(o); fcRef.current!.requestRenderAll(); refresh(); return }
    await rebuildRich(o, { html, bg: look.bg, bgAlpha: look.bgAlpha })
  }

  /** An old plain text box becomes a rich one in the same place, and opens */
  async function textToRich(t: Obj) {
    const tb = t as unknown as Textbox
    const { html, size, color } = htmlFromText(tb)
    const spec: RichSpec = { html, w: Math.max(60, tb.width * Math.abs(tb.scaleX)), size, color, ...(tb.backgroundColor ? { bg: String(tb.backgroundColor) } : {}) }
    const fc = fcRef.current!
    const fresh = buildRich(spec) as Obj
    const tl = t.translateToOriginPoint(t.getCenterPoint(), 'left', 'top')
    fresh.set({ angle: t.angle, opacity: t.opacity })
    fresh.setPositionByOrigin(tl, 'left', 'top')
    Object.assign(fresh, { uid: t.uid, layer: t.layer, name: t.name, pinned: t.pinned, studentHidden: t.studentHidden, studentDraggable: t.studentDraggable, clipPath: t.clipPath })
    await batch(() => {
      const i = fc.getObjects().indexOf(t)
      fc.discardActiveObject()
      fc.remove(t)
      applyEditorFlags(fresh)
      fc.insertAt(i, fresh)
    })
    editRich(fresh)
  }

  // ---------- tables ----------

  function addTable() {
    const t = buildTable(DEFAULT_TABLE) as Obj
    t.set({ left: SLIDE_WIDTH / 2, top: SLIDE_HEIGHT / 2 })
    add(t)
  }

  /** The table again from its recipe (+ patch); stretched — at its new size, lines and letters unscaled */
  function rebuildTable(o: Obj, patch: Partial<TableSpec> = {}): Promise<Obj> {
    const fc = fcRef.current!
    if (!fc.getObjects().includes(o)) return Promise.resolve(o) // already replaced (undo, a field's own undo)
    const t = o.table!
    const spec: TableSpec = { ...t, w: t.w * Math.abs(o.scaleX), h: t.h * Math.abs(o.scaleY), ...patch }
    const fresh = buildTable(spec) as Obj
    const c = o.getCenterPoint()
    fresh.set({ left: c.x, top: c.y, angle: o.angle, opacity: o.opacity })
    Object.assign(fresh, { uid: o.uid, layer: o.layer, name: o.name, pinned: o.pinned, studentHidden: o.studentHidden, studentDraggable: o.studentDraggable, clipPath: o.clipPath })
    return batch(() => {
      const i = fc.getObjects().indexOf(o)
      fc.discardActiveObject()
      fc.remove(o)
      applyEditorFlags(fresh)
      fc.insertAt(i, fresh)
      fc.setActiveObject(fresh)
    }).then(() => { refresh(); return fresh })
  }

  /** Center of the table's grid inside the group (texts taller than a cell may shift the group's own center) */
  function tableOrigin(o: Obj) {
    const grid = (o as unknown as Group).getObjects().find(c => c.type === 'path')
    return { x: grid?.left ?? 0, y: grid?.top ?? 0 }
  }

  function editCellAt(o: Obj, p: Point) {
    const local = util.transformPoint(p, util.invertTransform(o.calcTransformMatrix()))
    const g = tableOrigin(o)
    const i = cellAt(o.table!, local.x - g.x, local.y - g.y)
    if (i >= 0) editCell(o, i)
  }

  function editCell(o: Obj, index: number) {
    const fc = fcRef.current!
    const t = o.table!
    const b = cellBox(t, index)
    const g = tableOrigin(o)
    const center = util.transformPoint(new Point(b.x + g.x, b.y + g.y), o.calcTransformMatrix())
    const r = fc.upperCanvasEl.getBoundingClientRect()
    const z = fc.getZoom()
    const sx = Math.abs(o.scaleX) * z, sy = Math.abs(o.scaleY) * z
    setCellEdit({
      obj: o, index, value: t.cells[index] ?? '',
      box: { left: r.left + center.x * z - (b.w * sx) / 2, top: r.top + center.y * z - (b.h * sy) / 2, width: b.w * sx, height: b.h * sy, font: t.fontSize * sy },
    })
  }

  /** Enter/blur — keep the text; Tab — keep and go to the next cell (Shift+Tab — previous) */
  async function finishCell(value: string | null, step = 0) {
    const ed = cellEditRef.current
    if (!ed) return
    setCellEdit(null)
    let o = ed.obj
    const t = o.table!
    if (value !== null && value !== (t.cells[ed.index] ?? '')) {
      const cells = [...t.cells]
      cells[ed.index] = value
      o = await rebuildTable(o, { cells })
    }
    let next = ed.index + step
    const spec = o.table ?? t
    while (step && next >= 0 && next < spec.cols * spec.rows && isCovered(spec, next)) next += step
    if (step && next >= 0 && next < spec.cols * spec.rows) editCell(o, next)
  }

  /** Handles over the inner lines of the selected table: drag to make a column wider or a row taller */
  function tableHandles() {
    const fc = fcRef.current
    const o = active.length === 1 ? active[0] : null
    if (!fc || !o?.table || cellEdit || busy || tool || drawing || transforming || !wrapRef.current) return null
    if (Math.abs(o.scaleX - 1) > 1e-3 || Math.abs(o.scaleY - 1) > 1e-3 || ((o.angle % 360) + 360) % 360 > 0.5) return null
    const t = o.table
    const { xs, ys } = tableEdges(t)
    const g = tableOrigin(o)
    const m = o.calcTransformMatrix()
    const wrap = wrapRef.current.getBoundingClientRect(), cr = fc.upperCanvasEl.getBoundingClientRect(), z = fc.getZoom()
    const at = (x: number, y: number) => { const p = util.transformPoint(new Point(x + g.x, y + g.y), m); return { x: cr.left - wrap.left + p.x * z, y: cr.top - wrap.top + p.y * z } }
    const tl = at(xs[0], ys[0]), br = at(xs[t.cols], ys[t.rows])
    if (mergeMode) {
      const cellOf = (e: { clientX: number; clientY: number }) =>
        gridAt(t, xs[0] + (e.clientX - wrap.left - tl.x) / z, ys[0] + (e.clientY - wrap.top - tl.y) / z)
      const down = (e: React.PointerEvent) => {
        e.preventDefault()
        const a = cellOf(e)
        if (!a) return
        let b = a
        setSweep({ a, b })
        const move = (ev: PointerEvent) => { const c = cellOf(ev); if (c && (c.r !== b.r || c.c !== b.c)) { b = c; setSweep({ a, b }) } }
        const up = () => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', up)
          setSweep(null)
          const i = a.r * t.cols + a.c
          if (a.r === b.r && a.c === b.c) { if (!mergeOf(t, i)) return; rebuildTable(o, unmergeCell(t, i)) } // a click: split a merged cell
          else rebuildTable(o, mergeCells(t, a, b))
          setMergeMode(false) // one merge (or split) per press of the button
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
      }
      const hl = sweep && (() => {
        const p1 = at(xs[Math.min(sweep.a.c, sweep.b.c)], ys[Math.min(sweep.a.r, sweep.b.r)])
        const p2 = at(xs[Math.max(sweep.a.c, sweep.b.c) + 1], ys[Math.max(sweep.a.r, sweep.b.r) + 1])
        return <div style={{ position: 'absolute', left: p1.x, top: p1.y, width: p2.x - p1.x, height: p2.y - p1.y, background: 'rgba(74,144,226,.25)', border: '2px solid #4a90e2', pointerEvents: 'none', boxSizing: 'border-box' }} />
      })()
      return (
        <>
          <div data-testid="table-merge-area" onPointerDown={down}
            style={{ position: 'absolute', left: tl.x, top: tl.y, width: br.x - tl.x, height: br.y - tl.y, cursor: 'cell', zIndex: 5, outline: '2px dashed #4a90e2' }} />
          {hl}
        </>
      )
    }
    const start = (axis: 'col' | 'row', k: number, e: React.PointerEvent) => {
      e.preventDefault()
      e.stopPropagation()
      const from = axis === 'col' ? e.clientX : e.clientY
      let d = 0
      setEdgeDrag({ axis, k, d })
      const move = (ev: PointerEvent) => { d = (axis === 'col' ? ev.clientX : ev.clientY) - from; setEdgeDrag({ axis, k, d }) }
      const up = () => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
        setEdgeDrag(null)
        if (Math.abs(d) < 1) return
        if (axis === 'col') rebuildTable(o, { colW: moveEdge(tableShares(t.colW, t.cols), k, d / z, t.w) })
        else rebuildTable(o, { rowH: moveEdge(tableShares(t.rowH, t.rows), k, d / z, t.h) })
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
    }
    const handle = (axis: 'col' | 'row', k: number) => {
      const p = axis === 'col' ? at(xs[k + 1], 0) : at(0, ys[k + 1])
      const dragging = edgeDrag?.axis === axis && edgeDrag.k === k
      const off = dragging ? edgeDrag.d : 0
      const line = dragging ? '2px solid #4a90e2' : '1px dashed rgba(74,144,226,.55)'
      return (
        <div key={axis + k} data-testid={`table-${axis}-edge-${k}`} onPointerDown={e => start(axis, k, e)}
          title={axis === 'col' ? 'Потяните — шире или уже' : 'Потяните — выше или ниже'}
          style={axis === 'col'
            ? { position: 'absolute', left: p.x + off - 5, top: tl.y, width: 10, height: br.y - tl.y, cursor: 'col-resize', display: 'flex', justifyContent: 'center', zIndex: 5 }
            : { position: 'absolute', top: p.y + off - 5, left: tl.x, height: 10, width: br.x - tl.x, cursor: 'row-resize', display: 'flex', alignItems: 'center', zIndex: 5 }}>
          <div style={axis === 'col' ? { borderLeft: line, height: '100%' } : { borderTop: line, width: '100%' }} />
        </div>
      )
    }
    return (
      <>
        {Array.from({ length: t.cols - 1 }, (_, k) => handle('col', k))}
        {Array.from({ length: t.rows - 1 }, (_, k) => handle('row', k))}
      </>
    )
  }

  /** Vertex handles on/off for a polygon: drag a vertex to change the figure's shape */
  function toggleEditPoints(o: Obj, on = pointsEditRef.current !== o) {
    const fc = fcRef.current
    if (!fc) return
    const prev = pointsEditRef.current
    if (prev && prev !== o) toggleEditPoints(prev, false)
    if (on) {
      o.controls = isLineMark(o) ? lineEndControls() : o instanceof Rect ? rectCornerControls() : controlsUtils.createPolyControls(o as unknown as Polyline, { cursorStyle: 'pointer' })
      const kind = o.triKind
      if (kind && o instanceof Polygon && (o as unknown as Polyline).points.length === 3) {
        // the triangle stays right / isosceles / equilateral: the other vertices follow the dragged one
        const start = new WeakMap<object, Point[]>()
        Object.values(o.controls).forEach((c, i) => {
          c.actionHandler = (_e, transform, x, y) => {
            const poly = transform.target as unknown as Polyline & Obj
            if (!start.has(transform)) start.set(transform, figureVertices(poly)!)
            const v = dragTriangle(kind, start.get(transform)!, i, new Point(x, y))
            poly.set({ points: v.map(q => ({ x: q.x, y: q.y })), angle: 0, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0, flipX: false, flipY: false })
            poly.setDimensions()
            poly.setPositionByOrigin(new Point(poly.pathOffset.x, poly.pathOffset.y), 'center', 'center')
            poly.setCoords()
            return true
          }
        })
      }
      o.set({ hasBorders: false, cornerStyle: 'circle', cornerColor: '#4a90e2', cornerSize: 14, transparentCorners: false })
      o.setCoords()
      pointsEditRef.current = o
    } else {
      o.controls = controlsUtils.createObjectDefaultControls()
      o.set({ hasBorders: true, cornerStyle: 'rect', cornerColor: 'rgb(178,204,255)', cornerSize: 13, transparentCorners: true })
      o.setCoords()
      if (pointsEditRef.current === o) pointsEditRef.current = null
    }
    setPointsEdit(pointsEditRef.current)
    fc.requestRenderAll()
  }

  function rebuildMark(o: Obj, style?: Partial<MarkStyle>) {
    const fc = fcRef.current!
    const m = o.mark!
    const kind = m.kind as MarkKind
    const w = m.w * Math.abs(o.scaleX)
    const h = m.h * Math.abs(o.scaleY)
    const st: MarkStyle = {
      stroke: typeof o.stroke === 'string' ? o.stroke : markStyleRef.current.stroke,
      strokeWidth: o instanceof Group ? markStyleRef.current.strokeWidth : o.strokeWidth,
      ...style,
    }
    if (o instanceof Group) {
      const axes = o.getObjects()[0]
      if (typeof axes?.stroke === 'string') st.stroke = style?.stroke ?? axes.stroke
    }
    const fresh = buildMark(kind, w, MARKS[kind].drag === 'line' ? m.h : h, st) as Obj
    const c = o.getCenterPoint()
    fresh.set({ left: c.x, top: c.y, angle: o.angle, flipX: o.flipX, flipY: o.flipY, opacity: o.opacity })
    Object.assign(fresh, { uid: o.uid, layer: o.layer, name: o.name, pinned: o.pinned, studentHidden: o.studentHidden, studentDraggable: o.studentDraggable, clipPath: o.clipPath })
    batch(() => {
      const i = fc.getObjects().indexOf(o)
      fc.discardActiveObject()
      fc.remove(o)
      applyEditorFlags(fresh)
      fc.insertAt(i, fresh)
      fc.setActiveObject(fresh)
    })
  }

  // ---------- crop ----------

  function startCrop(img: FabricImage) {
    const fc = fcRef.current!
    setTool(null)
    const frame = cropFrame(img)
    muted.current++
    try {
      for (const o of fc.getObjects()) o.set({ evented: false })
      fc.add(frame)
      fc.setActiveObject(frame)
    } finally { muted.current-- }
    fc.requestRenderAll()
    setCropping({ img, frame })
  }

  function finishCrop(apply: boolean) {
    const fc = fcRef.current!
    const c = croppingRef.current
    if (!c) return
    setCropping(null)
    muted.current++
    try {
      fc.discardActiveObject()
      fc.remove(c.frame)
      if (apply) applyCrop(c.img, c.frame)
      for (const o of fc.getObjects() as Obj[]) applyEditorFlags(o)
      fc.setActiveObject(c.img)
    } finally { muted.current-- }
    fc.requestRenderAll()
    if (apply) changed()
    else refresh()
  }
  const croppingRef = useRef(cropping)
  croppingRef.current = cropping
  function cancelCrop() { if (croppingRef.current) finishCrop(false) }

  function resetCrop(img: FabricImage) {
    uncrop(img)
    fcRef.current!.requestRenderAll()
    changed()
  }

  const markTool = (k: MarkKind) => (
    <Tool key={k} on={tool === k} onClick={() => startTool(k)} title={MARKS[k].title}>{MARKS[k].icon}&nbsp;{MARKS[k].label}</Tool>
  )
  const markItem = (k: MarkKind) => ({ key: k, icon: MARKS[k].icon, label: MARKS[k].label, title: MARKS[k].title, on: tool === k, onClick: () => startTool(k) })

  // ---------- render ----------

  // the text's tools in the bar above may shift the slide: keep the field over its text
  useLayoutEffect(() => {
    if (!richEdit || !fcRef.current) return
    const p = richPlace(richEdit.obj)
    if (Math.abs(p.left - richEdit.left) > 0.5 || Math.abs(p.top - richEdit.top) > 0.5) setRichEdit({ ...richEdit, ...p })
  })

  // …and when the page scrolls or the window changes size
  const richObj = richEdit?.obj
  useEffect(() => {
    if (!richObj) return
    const follow = () => setRichEdit(ed => (ed ? { ...ed, ...richPlace(ed.obj) } : ed))
    window.addEventListener('scroll', follow, true)
    window.addEventListener('resize', follow)
    return () => { window.removeEventListener('scroll', follow, true); window.removeEventListener('resize', follow) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [richObj])

  const layerList = [...layersRef.current].reverse() // panel lists the topmost layer first
  const one = active.length === 1 ? active[0] : null
  const h = history.current

  return (
    <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
      {richEdit && (
        <RichEditor key={richEdit.obj.uid} html={richEdit.obj.rich!.html} size={richEdit.obj.rich!.size} color={richEdit.obj.rich!.color}
          width={richEdit.obj.rich!.w} bg={richEdit.obj.rich!.bg} bgAlpha={richEdit.obj.rich!.bgAlpha} left={richEdit.left} top={richEdit.top} scale={richEdit.scale}
          host={richHost} onDone={(html, look) => void finishRich(html, look)} />
      )}
      {cellEdit && (
        <textarea key={`${cellEdit.obj.uid}:${cellEdit.index}`} autoFocus data-testid="cell-edit" defaultValue={cellEdit.value}
          title="Enter — новая строка; Ctrl+Enter или клик мимо — готово; Tab — следующая клетка; Esc — отмена"
          onFocus={e => e.currentTarget.select()}
          onKeyDown={e => {
            e.stopPropagation()
            if (e.key === 'Escape') { e.preventDefault(); finishCell(null) }
            else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); finishCell(e.currentTarget.value) } // plain Enter — a new line in the cell
            else if (e.key === 'Tab') { e.preventDefault(); finishCell(e.currentTarget.value, e.shiftKey ? -1 : 1) }
          }}
          onBlur={e => finishCell(e.currentTarget.value)}
          style={{
            position: 'fixed', left: cellEdit.box.left, top: cellEdit.box.top, width: cellEdit.box.width, height: cellEdit.box.height,
            fontSize: cellEdit.box.font, fontFamily: 'sans-serif', textAlign: 'center', padding: 4, boxSizing: 'border-box',
            border: '2px solid #4a90e2', borderRadius: 2, background: '#fff', resize: 'none', zIndex: 50, lineHeight: 1.16,
          }} />
      )}
      {formula && (
        <Suspense fallback={null}>
          <FormulaDialog initial={formula.spec} editing={!!formula.obj}
            onDone={(spec, r) => applyFormula(formula.obj, spec, r).catch(e => live.current.onError(`Формула не вставилась: ${(e as Error).message}`))}
            onClose={() => setFormula(null)} />
        </Suspense>
      )}
      <div style={{ flex: 1, minWidth: 0 }}>
        {/* Tools: the basic row */}
        <div style={toolbar}>
          <Tool on={!tool && !drawing && !cropping} onClick={() => { setDrawingMode(null); setTool(null); cancelCrop() }}
            title="Выделить и передвинуть: клик — выделить, тянуть — двигать, рамкой по пустому месту — несколько (Esc — сюда же из любого инструмента)">➚&nbsp;Выделить</Tool>
          <Tool on={tool === 'text'} onClick={() => startTool('text')} title="Текст: кликните на слайде, где писать">T&nbsp;Текст</Tool>
          <ToolMenu label="◇ Фигуры" title="Фигуры" testId="menu-shapes" on={tool === 'polygon' || tool === 'triangle3'} sections={[{
            items: [
              { key: 'rect', icon: '▭', label: 'Прямоугольник', onClick: addRect },
              { key: 'ellipse', icon: '◯', label: 'Круг', onClick: addEllipse },
              { key: 'triangle3', icon: '◬', label: 'Треугольник', title: 'Кликните три вершины — треугольник любой формы; вершины потом двигаются (двойной клик по нему)', on: tool === 'triangle3', onClick: () => startTool('triangle3') },
              ...(Object.keys(SHAPES) as ShapeKind[]).filter(k => k !== 'triangle').map(k => ({ key: k, icon: SHAPES[k].icon, label: SHAPES[k].label, onClick: () => addShape(k) })),
              { key: 'table', icon: '▦', label: 'Таблица', title: 'Текст — двойным кликом по клетке; линии тянутся, клетки объединяются. В уроке это просто рисунок', onClick: addTable },
              { key: 'arrow', icon: '➜', label: 'Широкая стрелка', title: 'Фигура-стрелка с заливкой; тонкая стрелка — в «Линиях»', onClick: addArrow },
              { key: 'polygon', icon: '⬠', label: 'Многоугольник по точкам', title: 'Кликайте вершины; закончить — двойной клик, Enter или клик в первую точку', on: tool === 'polygon', onClick: () => startTool('polygon') },
            ],
          }]} />
          <ToolMenu label="╱ Линии" title="Линия, вектор, отрезок, пунктир" testId="menu-lines" on={!!tool && BASIC_LINES.includes(tool as MarkKind)}
            sections={[{ items: BASIC_LINES.map(k => markItem(k)) }]} />
          <Tool on={drawing === 'pencil'} onClick={() => setDrawingMode(drawing === 'pencil' ? null : 'pencil')} title="Карандаш (Shift — прямая, Esc — выйти)">✏&nbsp;Карандаш</Tool>
          <Tool on={drawing === 'marker'} onClick={() => setDrawingMode(drawing === 'marker' ? null : 'marker')} title="Маркер: полупрозрачный, для выделения (Shift — прямая, Esc — выйти)">🖍&nbsp;Маркер</Tool>
          <Tool on={tool === 'eraser'} onClick={() => startTool('eraser')} title="Ластик: стирает только то, по чему провели; стёртое место едет вместе с объектом (Ctrl+Z — вернуть)">⌫&nbsp;Ластик</Tool>
          <Tool on={tool === 'broom'} onClick={() => startTool('broom')} title="Метёлка: проведите по объектам — уберутся целиком (Ctrl+Z — вернуть)">🧹&nbsp;Метёлка</Tool>
          <span style={{ width: 1, alignSelf: 'stretch', background: '#d1d5db', margin: '0 4px' }} />
          <Tool onClick={async () => addFiles(await pickMediaFiles('image/*,application/pdf,.chtrn'))} disabled={!!busy} title="Картинка, страницы PDF или доска Chattern (.chtrn) — её слайды встанут после этого">
            🖼&nbsp;Картинка / PDF
          </Tool>
          <span style={{ flex: 1 }} />
          <Tool onClick={undo} disabled={!h.past.length} title="Отменить (Ctrl+Z)">↶</Tool>
          <Tool onClick={redo} disabled={!h.future.length} title="Повторить (Ctrl+Shift+Z)">↷</Tool>
          <ToolMenu label="▦ Сетка" title="Разметка слайда (клетка, линейка, пропись), цвет фона и линий" testId="menu-paper"
            on={!!pageRef.current.paper && pageRef.current.paper !== 'none'}
            sections={[
              { items: PAPERS.map(p => ({
                key: p.value, label: p.label, icon: PAPER_ICONS[p.value] ?? '▦',
                on: (pageRef.current.paper ?? 'none') === p.value,
                onClick: () => setPage({ paper: p.value === 'none' ? undefined : p.value }),
              })) },
              { items: [
                { key: 'background', icon: '', label: 'Фон', title: 'Цвет фона слайда', color: toHex(pageRef.current.background, '#ffffff'), onColor: c => setPage({ background: c }) },
                { key: 'lines', icon: '', label: 'Линии', title: 'Цвет линий разметки', color: toHex(pageRef.current.paperColor, DEFAULT_PAPER_COLOR), onColor: c => setPage({ paperColor: c }) },
                ...(pageRef.current.paperColor && toHex(pageRef.current.paperColor, DEFAULT_PAPER_COLOR) !== DEFAULT_PAPER_COLOR
                  ? [{ key: 'lines-reset', icon: '↺', label: 'Обычный цвет линий', onClick: () => setPage({ paperColor: undefined }) }] : []),
              ] },
            ]} />
        </div>

        {/* Tools: the subject row */}
        <div style={{ ...toolbar, background: '#f3f4f6' }} data-testid="subject-tools">
          <select value={toolset} onChange={e => setToolsetPick({ subject, set: e.target.value as Toolset })}
            title="Инструменты для предмета: сами ставятся по полю «Предмет» в свойствах урока; можно сменить для этого урока"
            data-testid="toolset" style={{ ...numInput, width: 150 }}>
            {(Object.keys(TOOLSETS) as Toolset[]).map(k => <option key={k} value={k}>{TOOLSETS[k]}</option>)}
          </select>
          {(toolset === 'math' || toolset === 'science' || toolset === 'all') && (
            <Tool onClick={() => setFormula({ obj: null, spec: { tex: '', color: '#1a1a1a' } })} title="Формула: дроби, корни, степени">∑&nbsp;Формула</Tool>
          )}
          {(toolset === 'math' || toolset === 'science' || toolset === 'all') && markTool('axes')}
          {toolset === 'science' && markTool('arrow')}
          {(toolset === 'math' || toolset === 'all') && (
            <ToolMenu label="△ Треугольники" title="Треугольники, которые остаются собой, когда двигаешь вершины" testId="menu-triangles" on={tool === 'iso3'} sections={[{
              items: [
                { key: 'iso3', icon: '△', label: 'Равнобедренный', title: 'Кликните вершину основания, потом вершину напротив — второй конец основания встанет сам', on: tool === 'iso3', onClick: () => startTool('iso3') },
                { key: 'equi', icon: '▵', label: 'Равносторонний', title: 'В середине слайда; вершины двигаются, оставаясь равносторонним', onClick: () => addShape('triangle') },
                { key: 'right', icon: SHAPES.rightTriangle.icon, label: 'Прямоугольный', title: 'Вершины двигаются, угол остаётся прямым', onClick: () => addShape('rightTriangle') },
              ],
            }]} />
          )}
          {(toolset === 'math' || toolset === 'all') && (Object.keys(FIGURE_TOOLS) as FigureTool[]).map(k => (
            <Tool key={k} on={tool === k} onClick={() => startTool(k)} title={FIGURE_TOOLS[k].title}>{FIGURE_TOOLS[k].icon}&nbsp;{FIGURE_TOOLS[k].label}</Tool>
          ))}
          {(toolset === 'russian' || toolset === 'all') && (
            <ToolMenu label="⌒ Члены предложения" title="Проведите под словом" testId="menu-sentence" on={!!tool && SENTENCE_MARKS.includes(tool as MarkKind)}
              sections={[{ title: 'Проведите под словом', items: SENTENCE_MARKS.map(k => markItem(k)) }]} />
          )}
          {(toolset === 'russian' || toolset === 'all') && (
            <ToolMenu label="⌒ Состав слова" title="Приставка, корень, суффикс, окончание, основа" testId="menu-morpheme" on={!!tool && MORPHEME_MARKS.includes(tool as MarkKind)}
              sections={[{ items: MORPHEME_MARKS.map(k => markItem(k)) }]} />
          )}
        </div>

        {/* Properties of the selection */}
        <div style={{ ...toolbar, minHeight: 34, background: drawing || tool ? '#eff6ff' : '#fafafa' }} data-testid="props">
          {busy && <span style={{ fontSize: 12, color: '#6b7280' }}>{busy}</span>}
          {/* Settings of the active tool (in place of the selection's properties: the slide doesn't jump) */}
          {(drawing || (tool && tool !== 'pipette')) && (
            <span style={{ display: 'contents' }} data-testid="tool-settings">
            {drawing && (
              <>
                <span style={{ fontSize: 12, color: '#1e40af' }}>{drawing === 'pencil' ? 'Карандаш' : 'Маркер'} — рисуйте на слайде; Shift — прямая; Esc — выйти</span>
                <ColorField value={brushes[drawing].color} title="Цвет" pick={pick}
                  onChange={c => setBrushes(b => ({ ...b, [drawing]: { ...b[drawing], color: c } }))} />
                <input type="range" min={1} max={drawing === 'marker' ? 60 : 40} value={brushes[drawing].width} title="Толщина"
                  onChange={e => setBrushes(b => ({ ...b, [drawing]: { ...b[drawing], width: Number(e.target.value) } }))} />
              </>
            )}
            {isFigureTool(tool) && (
              <>
                <span style={{ fontSize: 12, color: '#1e40af' }}>{FIGURE_TOOLS[tool].title} · Esc — выйти</span>
                {[1, 2, 3].map(n => (
                  <Tool key={n} on={markCount === n} onClick={() => setMarkCount(n)} title={`${n} ${tool === 'angleMark' ? (n === 1 ? 'дуга' : 'дуги') : (n === 1 ? 'штрих' : 'штриха')} — для ${['первой', 'второй', 'третьей'][n - 1]} пары равных`}>
                    {tool === 'angleMark' ? ['⌒', '⌒⌒', '⌒⌒⌒'][n - 1] : ['|', '||', '|||'][n - 1]}
                  </Tool>
                ))}
              </>
            )}
            {tool === 'eraser' && (
              <label style={propLabel} title="Толщина ластика">Размер
                <input type="number" min={4} max={200} step={4} value={eraserSize} data-testid="eraser-size"
                  onChange={e => setEraserSize(Math.max(4, Math.min(200, Math.round(Number(e.target.value) || 4))))} style={numInput} />
              </label>
            )}
            {tool && tool !== 'pipette' && tool !== 'polygon' && tool !== 'triangle3' && tool !== 'iso3' && tool !== 'eraser' && tool !== 'broom' && tool !== 'text' && (
              <>
                <ColorField value={markStyle.stroke} title="Цвет линии" pick={pick} onChange={c => setMarkStyle(m => ({ ...m, stroke: c }))} />
                <label style={propLabel}>Толщина
                  <input type="number" min={1} max={20} value={markStyle.strokeWidth} style={numInput}
                    onChange={e => setMarkStyle(m => ({ ...m, strokeWidth: Math.max(1, Math.min(20, Number(e.target.value) || 1)) }))} />
                </label>
              </>
            )}
            </span>
          )}

          {richEdit && <div ref={setRichHost} data-testid="rich-tools" style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }} />}
          {!drawing && !tool && !richEdit && (<>
          {!busy && !active.length && (
            <span data-testid="shortcuts-hint" style={{ fontSize: 13, color: '#9ca3af', cursor: 'help' }}
              title={'Shift+клик — добавить к выделению\nCtrl+C/V — копировать/вставить, Ctrl+D — дублировать\nCtrl+G — сгруппировать, Delete — удалить, стрелки — сдвинуть\nКартинку можно вставить из буфера или перетащить файлы на слайд'}>
              ⌨
            </span>
          )}
          {!busy && active.length > 1 && (
            <>
              <span style={{ fontSize: 12, color: '#6b7280' }}>Выделено: {active.length}</span>
              <LayerMenu layers={layersRef.current} value={active[0].layer} onLayer={id => toLayer(active, id)} />
              <ToolMenu label="⊞ Выровнять" title={"Выровнять выделенные друг по другу"} testId="menu-align" sections={[
                { items: ALIGN.filter(a => !a.many).map(a => ({ key: a.key, icon: a.icon, label: a.label, onClick: () => align(a.key) })) },
                ...(active.length > 2 ? [{ items: ALIGN.filter(a => a.many).map(a => ({ key: a.key, icon: a.icon, label: a.label, title: 'Крайние остаются на месте, остальные — с равными промежутками', onClick: () => align(a.key) })) }] : []),
              ]} />
              <Tool onClick={flipSelection} title="Отразить слева направо. Буквы рядом с фигурами остаются читаемыми">◭ Отразить</Tool>
              <Tool onClick={groupSelection} title="Сгруппировать: станут одним объектом (Ctrl+G)">▦ Сгруппировать</Tool>
              <Tool onClick={invertSelection} title="Инвертировать выбор: невыбранные станут выбранными">⇄</Tool>
              <Tool onClick={duplicate} title="Дублировать (Ctrl+D)">⧉ Дублировать</Tool>
              <Tool onClick={() => removeObjects(active)} title="Удалить (Delete)">✕ Удалить</Tool>
            </>
          )}
          {!busy && cropping && (
            <>
              <Tool onClick={() => finishCrop(true)} title="Обрезать по рамке">✓ Обрезать</Tool>
              <Tool onClick={() => finishCrop(false)} title="Отмена (Esc)">✕ Отмена</Tool>
            </>
          )}
          {!busy && !cropping && one && <ObjectProps obj={one} pick={pick} set={patch => (one.mark && ('strokeWidth' in patch || 'stroke' in patch) ? rebuildMark(one, patch as Partial<MarkStyle>) : setProp(one, patch))} />}
          {!busy && !cropping && one && isPointsFigure(one) && (
            <Tool on={pointsEdit === one} onClick={() => toggleEditPoints(one)} title="Двигать вершины (у линии — концы) по одной; или двойной клик по фигуре; Esc — обычная рамка">{isLineMark(one) ? '⟷ Двигать концы' : '⬠ Двигать вершины'}</Tool>
          )}
          {!busy && !cropping && one && !one.mark && figureVertices(one) && (
            <Tool onClick={() => labelVertices(one)} title="Буквы у вершин снаружи: A — внизу слева, дальше по часовой. Нажать ещё раз — вернуть буквы к вершинам после растягивания">A·B Подписать вершины</Tool>
          )}
          {!busy && !cropping && one?.rich && (() => {
            const r = one.rich
            const patch = (p: Partial<RichSpec>) => rebuildRich(one, p)
            return (
              <>
                <Tool onClick={() => editRich(one)} title="Писать и оформлять: жирный, курсив, размер, цвет, списки (или двойной клик по тексту)">✎ Редактировать текст</Tool>
                <label style={propLabel} title="Размер букв, где он не задан отдельно">Размер
                  <input type="number" min={8} max={200} value={r.size} style={numInput} data-testid="rich-base-size"
                    onChange={e => patch({ size: Math.max(8, Math.min(200, Number(e.target.value) || 8)) })} />
                </label>
                <label style={propLabel}>Цвет <ColorField value={toHex(r.color, '#1a1a1a')} onChange={c => patch({ color: c })} title="Цвет букв, где он не задан отдельно" pick={pick} /></label>
                <label style={propLabel}>Фон
                  <input type="checkbox" checked={!!r.bg} data-testid="rich-bg" onChange={e => patch({ bg: e.target.checked ? '#ffffff' : undefined })} />
                  {!!r.bg && <ColorField value={toHex(r.bg, '#ffffff')} onChange={c => patch({ bg: c })} title="Цвет фона" pick={pick} />}
                </label>
                {!!r.bg && (
                  <label style={propLabel} title="Прозрачность фона в процентах: 0 — сплошной, 90 — почти не виден; буквы остаются как есть">Прозрачность фона
                    <input type="number" min={0} max={90} step={5} value={r.bgAlpha ?? 0} style={{ ...numInput, width: 48 }} data-testid="rich-bg-alpha"
                      onChange={e => patch({ bgAlpha: Math.max(0, Math.min(90, Math.round(Number(e.target.value) || 0))) })} />
                  </label>
                )}
              </>
            )
          })()}
          {!busy && !cropping && one?.table && (() => {
            const t = one.table
            const patch = (p: Partial<TableSpec>) => rebuildTable(one, p)
            const resize = (cols: number, rows: number) => patch(resizeTable(t, cols, rows))
            return (
              <>
                <label style={propLabel}>Столбцы
                  <input type="number" min={1} max={MAX_COLS} value={t.cols} style={numInput} data-testid="table-cols"
                    onChange={e => resize(Math.max(1, Math.min(MAX_COLS, Number(e.target.value) || 1)), t.rows)} />
                </label>
                <label style={propLabel}>Строки
                  <input type="number" min={1} max={MAX_ROWS} value={t.rows} style={numInput} data-testid="table-rows"
                    onChange={e => resize(t.cols, Math.max(1, Math.min(MAX_ROWS, Number(e.target.value) || 1)))} />
                </label>
                <label style={propLabel} title="Фон клеток; без галочки — без фона">Фон
                  <input type="checkbox" checked={!!t.fill} onChange={e => patch({ fill: e.target.checked ? '#ffffff' : undefined })} data-testid="table-fill" />
                  {!!t.fill && <ColorField value={t.fill} onChange={c => patch({ fill: c })} title="Цвет фона таблицы" pick={pick} />}
                </label>
                <label style={propLabel} title="Прозрачность фона и шапки в процентах: 0 — сплошной, 100 — прозрачный; линии и текст остаются как есть">Прозрачность фона
                  <input type="number" min={0} max={100} step={5} value={t.fillAlpha ?? 0} style={{ ...numInput, width: 52 }} data-testid="table-fill-alpha"
                    onChange={e => patch({ fillAlpha: Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0))) })} />
                </label>
                <label style={propLabel}>Шапка
                  <input type="checkbox" checked={t.header} onChange={e => patch({ header: e.target.checked })} />
                  {t.header && <ColorField value={t.headerFill} onChange={c => patch({ headerFill: c })} title="Цвет шапки" pick={pick} />}
                </label>
                <label style={propLabel}>Текст
                  <input type="number" min={10} max={120} value={t.fontSize} style={numInput}
                    onChange={e => patch({ fontSize: Math.max(10, Math.min(120, Number(e.target.value) || 10)) })} />
                  <ColorField value={t.color} onChange={c => patch({ color: c })} title="Цвет текста" pick={pick} />
                </label>
                <label style={propLabel}>Линии
                  <ColorField value={t.stroke} onChange={c => patch({ stroke: c })} title="Цвет линий" pick={pick} />
                  <input type="number" min={1} max={12} value={t.strokeWidth} style={numInput}
                    onChange={e => patch({ strokeWidth: Math.max(1, Math.min(12, Number(e.target.value) || 1)) })} />
                </label>
                <Tool on={mergeMode} onClick={() => setMergeMode(m => !m)} title="Проведите мышью по клеткам — станут одной; клик по объединённой — разъединить. Одно действие на нажатие; Esc — отмена">⊞ Объединить клетки</Tool>
              </>
            )
          })()}
          {!busy && !cropping && one?.formula && (
            <Tool onClick={() => setFormula({ obj: one, spec: one.formula! })} title="Изменить формулу (или двойной клик по ней)">✎ Изменить формулу</Tool>
          )}
          {!busy && !cropping && one instanceof FabricImage && !(one as Obj).formula && (
            <>
              <Tool onClick={() => startCrop(one)} title="Обрезать картинку рамкой">✂ Обрезать</Tool>
              {isCropped(one) && <Tool onClick={() => resetCrop(one)} title="Вернуть картинку целиком">⤢ Целиком</Tool>}
            </>
          )}
          {!busy && one instanceof Group && !(one as Obj).rich && !(one as Obj).table && (
            <Tool onClick={ungroupSelection} title="Разгруппировать (Ctrl+Shift+G)">⊞ Разгруппировать</Tool>
          )}
          {!busy && one && (
            // the common actions keep their place at the right edge, as one block
            <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              {!one.table && !one.rich && (
                <label style={propLabel} title="Прозрачность в процентах: 0 — сплошной, 90 — почти не виден">Прозрачность
                  <input type="number" min={0} max={90} step={5} value={100 - Math.round(one.opacity * 100)} data-testid="transparency"
                    onChange={e => { const v = Math.max(0, Math.min(90, Math.round(Number(e.target.value) || 0))); setProp(one, { opacity: (100 - v) / 100 }) }}
                    style={{ ...numInput, width: 48 }} />
                </label>
              )}
              <ToolMenu label="⊞ Выровнять" title={"Выровнять на слайде: по краю или по центру"} testId="menu-align" sections={[
                { items: ALIGN.filter(a => !a.many).map(a => ({ key: a.key, icon: a.icon, label: a.label, onClick: () => align(a.key) })) },
                ...(false ? [{ items: ALIGN.filter(a => a.many).map(a => ({ key: a.key, icon: a.icon, label: a.label, title: 'Крайние остаются на месте, остальные — с равными промежутками', onClick: () => align(a.key) })) }] : []),
              ]} />
              {!one.table && <Tool onClick={flipSelection} title="Отразить слева направо. Буквы рядом с фигурами остаются читаемыми">◭</Tool>}
              <LayerMenu layers={layersRef.current} value={one.layer} onLayer={id => toLayer([one], id)} onMove={to => move(one, to)} />
              <Tool onClick={invertSelection} title="Инвертировать выбор: невыбранные станут выбранными">⇄</Tool>
              <Tool onClick={duplicate} title="Дублировать (Ctrl+D)">⧉</Tool>
              <Tool onClick={() => removeObjects([one])} title="Удалить (Delete)">✕</Tool>
            </span>
          )}
          </>)}
        </div>

        <div ref={wrapRef} style={{ position: 'relative' }}>
        <div
          ref={hostRef}
          data-testid="slide"
          onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(true) } }}
          onDragLeave={() => setDropping(false)}
          onDrop={e => { e.preventDefault(); setDropping(false); addFiles(Array.from(e.dataTransfer.files)) }}
          style={{
            maxWidth: '100%', borderRadius: 4, overflow: 'hidden', background: '#fff',
            border: `1px solid ${dropping ? '#4a90e2' : '#d1d5db'}`, boxShadow: dropping ? '0 0 0 3px #bfdbfe' : props.sheet ? '0 0 0 3px #7c3aed' : undefined,
          }}
        />
        {tableHandles()}
        </div>
      </div>

      {/* Layers */}
      <div style={{ width: 250, flexShrink: 0, alignSelf: 'stretch', display: 'flex', flexDirection: 'column' }}>
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 6 }}>
          <div style={{ ...sectionTitle, marginBottom: 0, flex: 1 }}>Слои</div>
          <button onClick={addLayer} title="Новый слой над текущим" data-testid="add-layer" style={smallBtn}>+ Слой</button>
        </div>
        <div data-testid="layers" style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 560, overflowY: 'auto' }}>
          {layerList.map((l, li) => {
            const items = objects.filter(o => o.layer === l.id).reverse()
            const open = expanded.has(l.id)
            const isActive = l.id === activeLayer
            return (
              <div key={l.id} data-testid="layer" data-layer={l.name} style={{
                borderRadius: 4, background: '#fff', border: `1px solid ${isActive ? '#4a90e2' : '#e5e7eb'}`,
                boxShadow: isActive ? '0 0 0 1px #4a90e2' : undefined,
              }}>
                <div onClick={() => setActiveLayer(l.id)} style={{ padding: '5px 6px', cursor: 'pointer' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 3 }}>
                    <button onClick={e => { e.stopPropagation(); setExpanded(x => { const n = new Set(x); if (n.has(l.id)) n.delete(l.id); else n.add(l.id); return n }) }}
                      title={open ? 'Свернуть' : 'Показать объекты слоя'} style={{ ...smallBtn, border: 'none', padding: 0, width: 14 }}>{open ? '▾' : '▸'}</button>
                    {renaming === l.id ? (
                      <input autoFocus defaultValue={l.name} onClick={e => e.stopPropagation()}
                        onBlur={e => { const v = e.target.value.trim(); if (v && v !== l.name) patchLayer(l.id, { name: v }); setRenaming(null) }}
                        onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setRenaming(null) }}
                        style={{ ...numInput, flex: 1, width: 'auto', padding: '1px 4px', fontSize: 12 }} />
                    ) : (
                      <span onDoubleClick={e => { e.stopPropagation(); setRenaming(l.id) }} title="Двойной клик — переименовать"
                        style={{ flex: 1, fontSize: 13, fontWeight: isActive ? 600 : 400, color: l.editorHidden ? '#9ca3af' : '#111827',
                          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {l.name} <span style={{ color: '#9ca3af', fontWeight: 400 }}>({items.length})</span>
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 2 }}>
                    <Flag on={!l.editorHidden} title={l.editorHidden ? 'Слой спрятан в редакторе (ученики его видят)' : 'Спрятать в редакторе, чтобы поработать с тем, что под ним'}
                      onClick={() => patchLayer(l.id, { editorHidden: !l.editorHidden || undefined })}>👁</Flag>
                    <Flag on={!!l.locked} title="Закрепить слой: объекты не выделяются и не двигаются" onClick={() => patchLayer(l.id, { locked: !l.locked || undefined })}>🔒</Flag>
                    <Flag on={!!l.studentHidden} title="Скрыть весь слой от учеников, пока учитель не откроет" onClick={() => patchLayer(l.id, { studentHidden: !l.studentHidden || undefined })}>🙈</Flag>
                    <Flag on={!!l.studentDraggable} title="Ученики могут двигать объекты этого слоя" onClick={() => patchLayer(l.id, { studentDraggable: !l.studentDraggable || undefined })}>✋</Flag>
                    <span style={{ flex: 1 }} />
                    <Flag title="Слой выше" disabled={li === 0} onClick={() => moveLayer(l.id, 1)}>▲</Flag>
                    <Flag title="Слой ниже" disabled={li === layerList.length - 1} onClick={() => moveLayer(l.id, -1)}>▼</Flag>
                    <Flag title="Удалить слой" disabled={layerList.length < 2} onClick={() => deleteLayer(l.id)}>✕</Flag>
                  </div>
                </div>
                {open && (
                  <div style={{ borderTop: '1px solid #f3f4f6', padding: '4px 4px 4px 14px', display: 'flex', flexDirection: 'column', gap: 3 }}>
                    {items.length === 0 && <div style={{ fontSize: 11, color: '#9ca3af' }}>Пусто</div>}
                    {items.map((o, i) => (
                      <div key={o.uid ?? i} data-testid="layer-object" onClick={() => select(o)} style={{
                        padding: '3px 5px', borderRadius: 3, cursor: o.selectable ? 'pointer' : 'default',
                        border: `1px solid ${active.includes(o) ? '#4a90e2' : '#f3f4f6'}`, background: '#fafafa',
                      }}>
                        <div style={{ fontSize: 12, color: '#374151', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginBottom: 2 }}>
                          {layerLabel(o)}
                        </div>
                        <div style={{ display: 'flex', gap: 2 }}>
                          <Flag on={!!o.pinned} title="Закрепить объект (не двигается, не выделяется)" onClick={() => toggle(o, 'pinned')}>📌</Flag>
                          <Flag on={!!o.studentHidden} title="Скрыт от ученика, пока учитель не откроет" onClick={() => toggle(o, 'studentHidden')}>🙈</Flag>
                          <Flag on={!!o.studentDraggable} title="Ученик может перетаскивать" onClick={() => toggle(o, 'studentDraggable')}>✋</Flag>
                          <span style={{ flex: 1 }} />
                          <Flag title="Выше" disabled={i === 0} onClick={() => move(o, 'up')}>▲</Flag>
                          <Flag title="Ниже" disabled={i === items.length - 1} onClick={() => move(o, 'down')}>▼</Flag>
                          <Flag title="Удалить" onClick={() => removeObjects([o])}>✕</Flag>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
        <span style={{ flex: 1, minHeight: 12 }} />
        {props.onPreview && (
          <button onClick={props.onPreview} title="Как увидят ученик и учитель (F5)" data-testid="preview" style={{
            alignSelf: 'center', padding: '9px 20px', borderRadius: 6, border: 'none',
            background: '#1e1e2e', color: '#fff', fontSize: 18, cursor: 'pointer',
          }}>▶ Просмотр</button>
        )}
      </div>
    </div>
  )
}

const SHAPE_DEFAULT = { fill: '#bfdbfe', stroke: '#1d4ed8', strokeWidth: 4, strokeUniform: true }
const SHAPE_KEY = 'colearn.editor.shapePaint'
/** The paint new figures get: the last fill / line / width set on a figure (one for all figures) */
function shapePaint(): typeof SHAPE_DEFAULT {
  try {
    const v = JSON.parse(localStorage.getItem(SHAPE_KEY) ?? '{}')
    return {
      ...SHAPE_DEFAULT,
      ...(typeof v.fill === 'string' ? { fill: v.fill } : {}),
      ...(typeof v.stroke === 'string' ? { stroke: v.stroke } : {}),
      ...(typeof v.strokeWidth === 'number' ? { strokeWidth: v.strokeWidth } : {}),
    }
  } catch { return SHAPE_DEFAULT }
}
/** Rub a stroke (slide coordinates, width w) out of an object: it joins the object's inverted mask,
 *  in the object's own coordinates, so the gap moves, turns and scales with it */
function eraseFrom(o: FabricObject, pts: Point[], w: number) {
  const inv = util.invertTransform(o.calcTransformMatrix())
  const local = pts.map(q => q.transform(inv))
  if (local.length === 1) local.push(local[0].add(new Point(0.01, 0)))
  const scale = Math.sqrt(Math.abs(o.scaleX * o.scaleY)) || 1
  const d = local.map((q, i) => `${i ? 'L' : 'M'} ${q.x} ${q.y}`).join(' ')
  const stroke = new Path(d, { fill: '', stroke: '#000', strokeWidth: w / scale, strokeLineCap: 'round', strokeLineJoin: 'round' })
  const mask = o.clipPath
  const old = mask instanceof Group && mask.inverted ? mask.removeAll() : []
  o.clipPath = new Group([...old, stroke], { inverted: true })
  o.set('dirty', true)
}

function rememberShapePaint(patch: Record<string, unknown>) {
  const keep: Record<string, unknown> = {}
  for (const k of ['fill', 'stroke', 'strokeWidth']) if (k in patch) keep[k] = patch[k]
  if (Object.keys(keep).length) localStorage.setItem(SHAPE_KEY, JSON.stringify({ ...shapePaint(), ...keep }))
}

/** #rrggbb → rgba() with the given opacity (marker) */
function withAlpha(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`
}

/** 'Слой N' with N one above the largest used */
function nextLayerName(layers: SlideLayer[]): string {
  const used = layers.map(l => /^Слой (\d+)$/.exec(l.name)?.[1]).filter(Boolean).map(Number)
  return `Слой ${Math.max(0, ...used) + 1}`
}

/** Topmost layer new objects can go to */
function topEditable(layers: SlideLayer[]): SlideLayer | undefined {
  return [...layers].reverse().find(l => !l.locked && !l.editorHidden)
}

function ObjectProps({ obj, set, pick }: { obj: Obj; set: (patch: Record<string, unknown>) => void; pick: PickColor }) {
  const isText = obj instanceof Textbox
  const isPath = obj.type === 'path'
  const isShape = !isText && !isPath && obj.type !== 'image' && !(obj instanceof Group)
  if (isShape) { const plain = set; set = patch => { rememberShapePaint(patch); plain(patch) } } // the next figure gets the same paint
  return (
    <>
      {isText && (
        <>
          <label style={propLabel}>Размер
            <input type="number" min={8} max={400} value={Math.round((obj as Textbox).fontSize)}
              onChange={e => set({ fontSize: Number(e.target.value) || 8 })} style={numInput} />
          </label>
          <label style={propLabel}>Цвет <ColorField value={toHex(obj.fill, '#000000')} onChange={c => set({ fill: c })} title="Цвет текста" pick={pick} /></label>
          <Tool on={(obj as Textbox).fontWeight === 'bold'} title="Жирный"
            onClick={() => set({ fontWeight: (obj as Textbox).fontWeight === 'bold' ? 'normal' : 'bold' })}><b>Ж</b></Tool>
          <Tool on={(obj as Textbox).fontStyle === 'italic'} title="Курсив"
            onClick={() => set({ fontStyle: (obj as Textbox).fontStyle === 'italic' ? 'normal' : 'italic' })}><i style={{ fontFamily: 'serif' }}>К</i></Tool>
          {(['left', 'center', 'right'] as const).map(a => (
            <Tool key={a} on={(obj as Textbox).textAlign === a} title={{ left: 'По левому краю', center: 'По центру', right: 'По правому краю' }[a]}
              onClick={() => set({ textAlign: a })}>{{ left: '⇤', center: '↔', right: '⇥' }[a]}</Tool>
          ))}
          <label style={propLabel}>Фон
            <input type="checkbox" checked={!!(obj as Textbox).backgroundColor}
              onChange={e => set({ backgroundColor: e.target.checked ? '#ffffff' : '' })} />
            {!!(obj as Textbox).backgroundColor && (
              <ColorField value={toHex((obj as Textbox).backgroundColor, '#ffffff')} onChange={c => set({ backgroundColor: c })} title="Цвет фона" pick={pick} />
            )}
          </label>
        </>
      )}
      {isShape && (
        <>
          <label style={propLabel}>Заливка
            <input type="checkbox" checked={!!obj.fill && obj.fill !== 'transparent'}
              onChange={e => set({ fill: e.target.checked ? (shapePaint().fill !== 'transparent' ? shapePaint().fill : '#bfdbfe') : 'transparent' })} />
            {!!obj.fill && obj.fill !== 'transparent' && (
              <ColorField value={toHex(obj.fill, '#bfdbfe')} onChange={c => set({ fill: c })} title="Цвет заливки" pick={pick} />
            )}
          </label>
        </>
      )}
      {(isShape || isPath) && (
        <>
          <label style={propLabel}>Линия <ColorField value={toHex(obj.stroke, '#000000')} onChange={c => set({ stroke: c })} title="Цвет линии" pick={pick} /></label>
          <label style={propLabel}>Толщина
            <input type="number" min={0} max={60} value={obj.strokeWidth} onChange={e => set({ strokeWidth: Math.max(0, Number(e.target.value) || 0) })} style={numInput} />
          </label>
        </>
      )}
    </>
  )
}

function layerLabel(o: Obj): string {
  if (o.name) return `${o instanceof Group ? '▦' : '•'}  ${o.name}`
  if (o.table) return `▦  Таблица ${o.table.cols}×${o.table.rows}`
  if (o instanceof Group) return `▦  Группа (${o.size()})`
  if (o instanceof Textbox) return `T  ${o.text.replace(/\s+/g, ' ').slice(0, 40) || '(пусто)'}`
  if (o.formula) return `∑  ${o.formula.tex.replace(/\s+/g, ' ').slice(0, 40)}`
  if (o.mediaName) return `🖼  ${o.mediaName}`
  return ({ rect: '▭  Прямоугольник', ellipse: '◯  Круг', circle: '◯  Круг', line: '╱  Линия', polygon: '⬠  Многоугольник', path: '✏  Рисунок' } as Record<string, string>)[o.type] ?? o.type
}

/** CSS color (hex/rgb/named-ish) → #rrggbb for <input type=color> */
function toHex(c: unknown, fallback: string): string {
  if (typeof c !== 'string' || !c) return fallback
  if (/^#[0-9a-f]{6}$/i.test(c)) return c
  if (/^#[0-9a-f]{3}$/i.test(c)) return '#' + [...c.slice(1)].map(x => x + x).join('')
  const m = c.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/)
  if (m) return '#' + m.slice(1, 4).map(n => Number(n).toString(16).padStart(2, '0')).join('')
  const ctx = document.createElement('canvas').getContext('2d')!
  ctx.fillStyle = c
  return /^#[0-9a-f]{6}$/i.test(ctx.fillStyle) ? ctx.fillStyle : fallback
}

/** Which layer the selection is in; changing it moves the objects there */
/** «Слой ▾»: move to another layer; order within the layer (one higher/lower keep the menu open for repeats) */
function LayerMenu({ layers, value, onLayer, onMove }: {
  layers: SlideLayer[]; value?: string; onLayer: (id: string) => void; onMove?: (to: 'up' | 'down' | 'top' | 'bottom') => void
}) {
  return (
    <ToolMenu label="◫ Слой" title="Перенести в другой слой, поднять или опустить в своём слое" testId="menu-layer" sections={[
      { title: 'Переместить в слой', items: [...layers].reverse().map(l => ({
        key: l.id, icon: l.id === value ? '✓' : '', label: l.name + (l.locked ? ' 🔒' : ''), on: l.id === value,
        onClick: () => { if (l.id !== value) onLayer(l.id) },
      })) },
      ...(onMove ? [{ title: 'В своём слое', items: [
        { key: 'top', icon: '⤒', label: 'Поверх всех', onClick: () => onMove('top') },
        { key: 'up', icon: '↑', label: 'Выше', stay: true, onClick: () => onMove('up') },
        { key: 'down', icon: '↓', label: 'Ниже', stay: true, onClick: () => onMove('down') },
        { key: 'bottom', icon: '⤓', label: 'Под всеми', onClick: () => onMove('bottom') },
      ] }] : []),
    ]} />
  )
}

function Tool({ on, title, disabled, onClick, children }: {
  on?: boolean; title: string; disabled?: boolean; onClick: () => void; children: React.ReactNode
}) {
  return (
    <button title={title} aria-label={title} aria-pressed={on} disabled={disabled} onClick={onClick} style={{
      padding: '4px 10px', borderRadius: 4, fontSize: 13, color: '#374151', minWidth: 32,
      border: `1px solid ${on ? '#4a90e2' : '#d1d5db'}`, background: on ? '#dbeafe' : '#fff', opacity: disabled ? 0.4 : 1,
    }}>{children}</button>
  )
}

function Flag({ on, title, disabled, onClick, children }: {
  on?: boolean; title: string; disabled?: boolean; onClick: () => void; children: React.ReactNode
}) {
  return (
    <button title={title} aria-label={title} aria-pressed={on} disabled={disabled}
      onClick={e => { e.stopPropagation(); onClick() }} style={{
      width: 24, height: 22, padding: 0, borderRadius: 3, fontSize: 12, lineHeight: '20px',
      border: `1px solid ${on ? '#4a90e2' : '#e5e7eb'}`, background: on ? '#dbeafe' : '#f9fafb',
      opacity: disabled ? 0.35 : on === false ? 0.55 : 1,
    }}>{children}</button>
  )
}

const toolbar: React.CSSProperties = {
  display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBottom: 6, padding: 4, borderRadius: 4,
}
const propLabel: React.CSSProperties = { fontSize: 12, color: '#6b7280', display: 'flex', alignItems: 'center', gap: 4 }
const numInput: React.CSSProperties = { width: 56, padding: '3px 6px', border: '1px solid #d1d5db', borderRadius: 4 }
const smallBtn: React.CSSProperties = {
  fontSize: 12, padding: '2px 8px', borderRadius: 4, border: '1px solid #d1d5db', background: '#fff', color: '#374151', cursor: 'pointer',
}
const sectionTitle: React.CSSProperties = {
  fontSize: 12, fontWeight: 600, color: '#6b7280', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6,
}
