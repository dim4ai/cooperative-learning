// Opening our lesson file (*.colesson, LESSON_FORMAT.md): a zip with `mimetype`, lesson.json and media/.
// The stages and their slides stay as they are: each slide becomes a board of its own (stages.ts), at the
// top of its page and as wide as the page. Slide layers become board layers (merged by name), pinned
// objects are locked; what is hidden from the student keeps its flag and is opened by the teacher one by one.
//
// Saving (writeLesson): a lesson goes back into its stages and slides, with what was written on them.
// An ordinary board: every page with something on it becomes a slide of that page's shape (1600 wide),
// which remembers its place (`page: [column, row]`). The sheet and bookmarks go to `pair`.
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate'
import { picture, placeJson, shrinkImage, type Pic } from './pictures'
import type { Bookmark, Layer } from './board'
import { slidesOf, type Block, type Lesson, type Stage } from './stages'
import type { Sheet } from './paper'

const LESSON_MIME = 'application/vnd.colearn.lesson+zip'
const SLIDE_W = 1600
const SLIDE_H = 900

export function isLesson(bytes: Uint8Array): boolean {
  // zip, and its first entry is the uncompressed "mimetype" (name from byte 30, then the value)
  return bytes[0] === 0x50 && bytes[1] === 0x4b && strFromU8(bytes.subarray(30, 38)) === 'mimetype'
}

type Json = Record<string, unknown>
type SlideLayer = { id: string; name?: string; locked?: boolean; studentHidden?: boolean; studentDraggable?: boolean }

/** The lesson editor's recipes (how to redraw a mark, the cells of a table…): no use here, kept in `ed` for saving */
const EDITOR_ONLY = ['mark', 'name', 'formula', 'vertexLabels', 'table', 'triKind', 'rich']
const OURS = ['uid', 'mediaName', 'pinned', 'studentHidden', 'studentDraggable', 'layer', 'id', 'z', 'slide', 'fromLesson', 'drag', 'secret', 'ed', 'locked']

const rid = () => 'L' + Math.random().toString(36).slice(2, 10)

/**
 * Reads a lesson into board objects (board coordinates) and the layers they need.
 * `page` — the board page size; pages go down from (0, 0).
 */
export type SavedBoard = { sheet?: Partial<Sheet>; bookmarks?: Bookmark[]; lesson?: boolean; zoom?: number }

export type ReadLesson = {
  objects: Json[]
  layers: Layer[]
  slides: number
  title: string
  /** the stages and slides; null — a saved ordinary board */
  lesson: Lesson | null
  /** the stages as in the file, and the files attached to them */
  blocks: Block[]
  media: Record<string, Uint8Array>
}

/** The board saved by us, if the file is one: its sheet and bookmarks (open it before reading the objects) */
export async function lessonBoard(file: Blob): Promise<SavedBoard | null> {
  const lesson = await parse(file)
  const pair = lesson.json.pair
  return pair && typeof pair === 'object' ? pair : null
}

async function parse(file: Blob) {
  const entries = unzipSync(new Uint8Array(await file.arrayBuffer()))
  if (strFromU8(entries['mimetype'] ?? new Uint8Array()) !== LESSON_MIME) throw new Error('not a lesson')
  const json = JSON.parse(strFromU8(entries['lesson.json']))
  if (json?.version !== 1 || !Array.isArray(json.blocks)) throw new Error('unknown version')
  return { entries, json }
}

export async function readLesson(file: Blob, page: { w: number; h: number }): Promise<ReadLesson> {
  const { entries, json: lesson } = await parse(file)
  /** saved from our board: layers are the board's own (by id), flags stay on layers */
  const ours = !!lesson.pair
  /** with stages and slides, not one board */
  const staged = !ours || !!lesson.pair.lesson

  const pics = new Map<string, Promise<Pic | null>>()
  const pic = (name: string) => {
    if (!pics.has(name)) {
      const data = entries[`media/${name}`]
      pics.set(name, data ? picture(data).catch(() => null) : Promise.resolve(null))
    }
    return pics.get(name)!
  }

  const layers: Layer[] = []
  const byKey = new Map<string, Layer>()
  /** bottom to top: the lowest place a layer had on any slide */
  const rank = new Map<string, number>()
  /** `slide`: in a lesson each slide has its own layers; an ordinary board's are the same on every page */
  const layerFor = (l: Omit<Layer, 'id'> & { id?: string }, at: number) => {
    const key = `${l.slide ?? ''}/${l.id ?? l.name}`
    let L = byKey.get(key)
    if (!L) {
      L = { ...l, id: rid(), name: l.name.slice(0, 40) }
      byKey.set(key, L)
      layers.push(L)
    }
    rank.set(L.id, Math.min(rank.get(L.id) ?? Infinity, at))
    return L.id
  }
  const flags = (l: SlideLayer) => ({
    ...(l.locked && (ours || !l.studentDraggable) ? { locked: true } : {}),
    ...(l.studentHidden ? { studentHidden: true } : {}),
    ...(l.studentDraggable ? { studentDraggable: true } : {}),
  })

  const clean = async (objs: Json[]): Promise<Json[]> => {
    const out: Json[] = []
    for (const src of objs) {
      const o: Json = {}
      const ed: Json = {}
      for (const [k, v] of Object.entries(src)) {
        if (EDITOR_ONLY.includes(k)) ed[k] = v
        else if (!OURS.includes(k)) o[k] = v
      }
      if (Object.keys(ed).length) o.ed = ed
      if (String(o.type).toLowerCase() === 'image') {
        const p = typeof src.mediaName === 'string' ? await pic(src.mediaName) : null
        if (!p) continue // its picture isn't in the file
        shrinkImage(o, p)
      }
      if (Array.isArray(o.objects)) o.objects = await clean(o.objects as Json[])
      out.push(o)
    }
    return out
  }

  const objects: Json[] = []
  const zOf = new Map<Json, number>()
  const k = page.w / SLIDE_W
  let row = 0
  const stages: Stage[] = []
  const blocks: Block[] = []
  const media: Record<string, Uint8Array> = {}
  for (const [n, block] of (lesson.blocks as Json[]).entries()) {
    // `task`: lessons made before 11.12.2026 have it; the format no longer does
    const { slides: inBlock, scene, task: _task, ...rest } = block as { slides?: Json[]; scene?: Json; task?: unknown }
    const slides: Json[] = Array.isArray(inBlock) ? inBlock : scene ? [scene] : []
    if (staged && !slides.length) slides.push({}) // a stage without slides: an empty one to write on
    const stage: Stage = { id: rid(), title: String((block as Json).title ?? '').trim() || `Этап ${n + 1}`, slides: [] }
    for (const a of ((block as Json).attachments as Json[]) ?? []) {
      const data = typeof a?.name === 'string' && entries[`media/${a.name}`]
      if (data) media[a.name as string] = data
    }
    for (const slide of slides) {
      const id = rid()
      const srcObjs = (Array.isArray(slide.objects) ? slide.objects : []) as Json[]
      const order = (Array.isArray(slide.layers) ? slide.layers : []) as SlideLayer[]
      const slideLayers = new Map<string, SlideLayer>(order.map((l) => [l.id, l]))
      const placed: Json[] = []
      const on = staged ? { slide: id } : {}
      const own = (L: SlideLayer) => ({ ...on, ...(staged || ours ? { id: L.id } : {}), name: L.name || 'Слой', ...flags(L) })
      if (ours || staged) order.forEach((L, i) => layerFor(own(L), i)) // empty ones too
      const cleaned = await clean(srcObjs)
      let ci = 0
      for (const src of srcObjs) {
        if (String(src.type).toLowerCase() === 'image' && !(typeof src.mediaName === 'string' && (await pic(src.mediaName)))) continue
        const o = cleaned[ci++]
        if (ours && typeof src.z === 'number') zOf.set(o, src.z)
        const L = slideLayers.get(src.layer as string)
        if (src.pinned && (ours || !src.studentDraggable)) o.locked = true
        if (src.studentHidden || (!ours && L?.studentHidden)) o.secret = 'hidden'
        else if (src.secret === 'open') o.secret = 'open'
        if (staged) {
          o.slide = id
          if (!ours || src.fromLesson) o.fromLesson = true
          if (ours ? typeof src.studentDraggable === 'boolean' : src.studentDraggable) o.drag = src.studentDraggable
        }
        // its place among the slide's layers; without layers: backdrop, then the rest
        o.layer = L ? layerFor(own(L), order.indexOf(L)) : layerFor({ ...on, name: o.locked ? 'Подложка' : 'Слой урока' }, o.locked ? -1 : 1)
        placed.push(o)
      }
      if (staged) {
        const hex = (v: unknown) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : '')
        const own = slide.sheet && typeof slide.sheet === 'object' ? (slide.sheet as Partial<Sheet>) : null // saved here
        const bg = hex(slide.background)
        const sheet = own ?? { paper: (slide.paper as Sheet['paper']) || 'none', color: hex(slide.paperColor) || '#93c5fd', unit: k, bg: bg === '#ffffff' ? '' : bg }
        placeJson(placed, k, 0, 0, true)
        stage.slides.push({ id, sheet })
      } else {
        const spot = Array.isArray(slide.page) && slide.page.length === 2 && slide.page.every(Number.isInteger) ? (slide.page as number[]) : null
        const w = Number(slide.width) > 0 ? Number(slide.width) : SLIDE_W
        if (spot) placeJson(placed, page.w / w, spot[0] * page.w, spot[1] * page.h)
        else placeJson(placed, k, 0, row * page.h)
      }
      objects.push(...placed)
      // what is written goes to a layer above the slide's: the eraser won't cut them
      if (staged && !layers.some((l) => l.slide === id && l.name === 'Записи')) layerFor({ ...on, name: 'Записи' }, 1e6)
      row++
    }
    if (stage.slides.length) {
      stages.push(stage)
      blocks.push(rest)
    }
  }
  layers.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!) // stable: ties keep the order met
  if (zOf.size) objects.sort((a, b) => (zOf.get(a) ?? 0) - (zOf.get(b) ?? 0))
  const title = String(lesson.meta?.title ?? '')
  const zoom = Number(lesson.pair?.zoom)
  const made: Lesson | null =
    staged && stages.length
      ? { id: rid(), title, scale: k, stages, slide: stages[0].slides[0].id, free: false, ...(zoom > 0.1 && zoom < 20 ? { zoom } : {}) }
      : null
  return { objects, layers, slides: row, title, lesson: made, blocks, media }
}

// ---------- saving ----------

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg' }

/** A picture's src (data URL, or a link) → its bytes and file extension */
async function bytesOf(src: string): Promise<{ data: Uint8Array; ext: string } | null> {
  try {
    const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(src)
    if (m) {
      const data = m[2] ? Uint8Array.from(atob(m[3]), (c) => c.charCodeAt(0)) : strToU8(decodeURIComponent(m[3]))
      return { data, ext: EXT[m[1]] ?? 'png' }
    }
    const r = await fetch(src)
    if (!r.ok) return null
    return { data: new Uint8Array(await r.arrayBuffer()), ext: EXT[r.headers.get('content-type') ?? ''] ?? 'png' }
  } catch {
    return null
  }
}

/**
 * The board → a lesson file. `items`: each object (Fabric JSON, board coordinates) with the page
 * its middle is on; `page`: the page size on the board.
 */
export async function writeLesson(a: {
  title: string
  items: { obj: Json; page: [number, number] }[]
  layers: Layer[]
  sheet: Sheet
  bookmarks: Bookmark[]
  page: { w: number; h: number }
  /** the lesson on the board, its stages as in the file (and the files attached), and the zoom now */
  lesson?: Lesson | null
  blocks?: Block[]
  files?: Record<string, Uint8Array>
  zoom?: number
}): Promise<Blob> {
  const media: Record<string, Uint8Array> = {}
  const names = new Map<string, string | null>()
  const nameOf = async (src: string) => {
    if (!names.has(src)) {
      const got = await bytesOf(src)
      let name: string | null = null
      if (got) {
        name = `pair-${names.size + 1}.${got.ext}`
        media[name] = got.data
      }
      names.set(src, name)
    }
    return names.get(src)!
  }
  // our fields → the format's: id → uid, locked → pinned, src → mediaName
  const out = async (o: Json, top: boolean): Promise<Json | null> => {
    const r: Json = {}
    for (const [k, v] of Object.entries(o)) if (!['id', 'locked', 'layer', 'src', 'slide', 'drag', 'ed'].includes(k)) r[k] = v
    if (top) delete r.visible // off only because another slide is shown now
    if (o.ed && typeof o.ed === 'object') Object.assign(r, o.ed)
    if (typeof o.drag === 'boolean') r.studentDraggable = o.drag
    if (o.secret === 'hidden') r.studentHidden = true
    if (top && o.id) r.uid = o.id
    if (top && o.locked) r.pinned = true
    if (top) r.layer = a.layers.some((l) => l.id === o.layer) ? o.layer : a.layers[0]?.id
    if (String(o.type).toLowerCase() === 'image') {
      const name = typeof o.src === 'string' ? await nameOf(o.src) : null
      if (!name) return null
      r.mediaName = name
    }
    if (Array.isArray(o.objects)) r.objects = (await Promise.all((o.objects as Json[]).map((c) => out(c, false)))).filter(Boolean)
    return r
  }

  const W = SLIDE_W
  const s = W / a.page.w
  const H = Math.round(a.page.h * s)
  const L = a.lesson ?? null
  const bySlide = new Map<string, Json[]>(slidesOf(L).map((p) => [p.id, []]))
  const byPage = new Map<string, { page: [number, number]; objs: Json[] }>()
  for (const [z, it] of a.items.entries()) {
    if (L) {
      const on = bySlide.get(it.obj.slide as string)
      const o = on && (await out(it.obj, true))
      if (!o) continue
      o.z = z
      on.push(o)
      continue
    }
    const key = it.page.join(',')
    if (!byPage.has(key)) byPage.set(key, { page: it.page, objs: [] })
    const o = await out(it.obj, true)
    if (!o) continue
    o.z = z // what is above what across pages too
    byPage.get(key)!.objs.push(o)
  }
  const layersOn = (slide?: string) =>
    a.layers
      .filter((l) => l.slide === slide)
      .map((l) => ({ id: l.id, name: l.name, ...(l.locked ? { locked: true } : {}), ...(l.studentHidden ? { studentHidden: true } : {}), ...(l.studentDraggable ? { studentDraggable: true } : {}) }))
  const layers = layersOn()
  const slides = [...byPage.values()]
    .sort((p, q) => p.page[1] - q.page[1] || p.page[0] - q.page[0])
    .map(({ page: [i, j], objs }) => {
      placeJson(objs, s, -i * W, -j * a.page.h * s)
      return { id: rid(), engine: 'fabric', width: W, height: H, background: '#ffffff', page: [i, j], layers, objects: objs }
    })
  const fileBlocks = L?.stages.map((stage, i) => {
    const was = a.blocks?.[i]
    // an attachment whose file is gone (the page was reloaded) would only point nowhere
    const attachments = ((was?.attachments as Json[]) ?? []).filter((x) => a.files?.[x.name as string])
    for (const x of attachments) media[x.name as string] = a.files![x.name as string]
    return {
      id: rid(),
      type: 'individual',
      duration: 5,
      teacherNote: '',
      ...was,
      title: stage.title,
      attachments,
      slides: stage.slides.map((p) => {
        const objs = bySlide.get(p.id)!
        placeJson(objs, 1 / L.scale, 0, 0, true)
        const { paper, color, bg } = p.sheet
        const ruled = paper && paper !== 'none' && paper !== 'dots'
        return {
          id: rid(), engine: 'fabric', width: SLIDE_W, height: SLIDE_H, background: bg || '#ffffff',
          ...(ruled ? { paper, paperColor: color } : {}),
          sheet: p.sheet, layers: layersOn(p.id), objects: objs,
        }
      }),
    }
  })
  const lesson = {
    version: 1,
    meta: { title: a.title, createdAt: new Date().toISOString().slice(0, 10) },
    blocks: fileBlocks ?? [{ id: rid(), type: 'pairs', title: a.title || 'Доска', duration: 45, teacherNote: '', attachments: [], slides }],
    pair: { sheet: a.sheet, bookmarks: L ? a.bookmarks.map((b) => ({ ...b, slide: slidesOf(L).findIndex((p) => p.id === b.slide) })) : a.bookmarks, ...(L ? { lesson: true, zoom: a.zoom } : {}) },
  }
  const files: Zippable = { mimetype: [strToU8(LESSON_MIME), { level: 0 }], 'lesson.json': strToU8(JSON.stringify(lesson)) }
  for (const [name, data] of Object.entries(media)) files[`media/${name}`] = [data, { level: 0 }]
  return new Blob([zipSync(files) as BlobPart], { type: LESSON_MIME })
}
