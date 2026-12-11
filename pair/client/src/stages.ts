// A lesson opened on the board: stages with slides. Each slide is a board of its own (the same canvas
// shows the objects of one slide at a time). The teacher turns the slides for both, and may let the
// student turn them too. The teacher's notes stay in the teacher's browser.
import type { Board } from './board'
import type { Sheet } from './paper'
import { icons } from './icons'

export interface Slide {
  id: string
  /** its ruling and background */
  sheet: Partial<Sheet>
}
export interface Stage {
  id: string
  title: string
  slides: Slide[]
}
export interface Lesson {
  id: string
  title: string
  /** board units per slide pixel */
  scale: number
  stages: Stage[]
  /** the slide shown now */
  slide: string
  /** the student may turn the slides too */
  free: boolean
  /** the zoom it was saved at, against the one that fits a slide */
  zoom?: number
}

export function slidesOf(lesson: Lesson | null): Slide[] {
  return lesson ? lesson.stages.flatMap((s) => s.slides) : []
}

/** A lesson from the other side, checked; null if it is not one */
export function validLesson(x: unknown): Lesson | null {
  const l = x as Lesson
  if (!l || typeof l.id !== 'string' || !Array.isArray(l.stages)) return null
  const stages = l.stages
    .filter((s) => s && typeof s.id === 'string' && Array.isArray(s.slides))
    .map((s) => ({
      id: s.id,
      title: String(s.title ?? '').slice(0, 200),
      slides: s.slides.filter((p) => p && typeof p.id === 'string').map((p) => ({ id: p.id, sheet: p.sheet && typeof p.sheet === 'object' ? p.sheet : {} })),
    }))
    .filter((s) => s.slides.length)
  const ids = stages.flatMap((s) => s.slides.map((p) => p.id))
  if (!ids.length) return null
  return {
    id: l.id,
    title: String(l.title ?? '').slice(0, 200),
    scale: Number.isFinite(l.scale) && l.scale > 0.05 && l.scale < 10 ? l.scale : 0.5,
    stages,
    slide: ids.includes(l.slide) ? l.slide : ids[0],
    free: !!l.free,
  }
}

/** A stage as the lesson file has it, without its slides: the teacher's notes, the length… */
export type Block = Record<string, unknown>

// What the file says about the stages (and files attached to them) is not sent to the student. It is kept
// here by the lesson's id, and for this tab, so that a reloaded page has the notes again.
const docs = new Map<string, { blocks: Block[]; media: Record<string, Uint8Array> }>()
const KEY = 'pair.blocks.'

export function keepBlocks(id: string, blocks: Block[], media: Record<string, Uint8Array>) {
  docs.set(id, { blocks, media })
  try {
    sessionStorage.setItem(KEY + id, JSON.stringify(blocks))
  } catch {}
}

export function blocksOf(id: string): { blocks: Block[]; media: Record<string, Uint8Array> } {
  let d = docs.get(id)
  if (!d) {
    let blocks: Block[] = []
    try {
      const v = JSON.parse(sessionStorage.getItem(KEY + id) ?? '[]')
      if (Array.isArray(v)) blocks = v
    } catch {}
    docs.set(id, (d = { blocks, media: {} }))
  }
  return d
}

type Side = 'right' | 'left' | 'bottom'
const NOTES_KEY = 'pair.notes'

/** The lesson's part of the top bar, and the teacher's notes beside the board */
export function lessonBar(o: {
  board: Board
  app: HTMLElement
  teacher: boolean
  btn: (icon: string, title: string, on: () => void, cls?: string) => HTMLButtonElement
  popover: (button: HTMLElement, fill: (pop: HTMLElement) => void) => () => void
  closePops: () => void
  turn: (slideId: string) => void
}) {
  const { board, app, teacher, btn } = o
  const el = document.createElement('div')
  el.className = 'section lesson-bar'
  el.hidden = true

  const spot = () => {
    const L = board.lesson
    if (!L) return null
    const all = slidesOf(L)
    const at = all.findIndex((s) => s.id === L.slide)
    const stage = L.stages.findIndex((s) => s.slides.some((p) => p.id === L.slide))
    return { L, all, at, stage }
  }
  const may = () => !!board.lesson && (teacher || board.lesson.free)
  const step = (d: number) => {
    const s = spot()
    const to = s?.all[s.at + d]
    if (to && may()) o.turn(to.id)
  }

  const listBtn = btn('', 'Этапы урока', () => {}, 'stage-now')
  const prev = btn(icons.prev, 'Предыдущий слайд · PageUp', () => step(-1), 'turn')
  const count = document.createElement('span')
  count.className = 'slide-count'
  const next = btn(icons.next, 'Следующий слайд · PageDown', () => step(1), 'turn')
  const notesBtn = btn(icons.notes, 'Подсказки: заметки к этапу, видите только вы', () => setNotes({ on: !notes.on }))
  el.append(listBtn, prev, count, next, ...(teacher ? [notesBtn] : []))

  const refreshList = o.popover(listBtn, (pop) => {
    pop.classList.add('stages-pop')
    const s = spot()
    if (!s) return
    const head = document.createElement('p')
    head.className = 'pop-head'
    head.textContent = s.L.title || 'Урок'
    pop.append(head)
    let current: HTMLElement | null = null
    s.L.stages.forEach((stage, i) => {
      const row = document.createElement('div')
      row.className = 'stage-row'
      row.classList.toggle('on', i === s.stage)
      if (i === s.stage) current = row
      const name = document.createElement('button')
      name.className = 'wide'
      name.textContent = `${i + 1}. ${stage.title}`
      name.addEventListener('click', () => {
        o.closePops()
        o.turn(stage.slides[0].id)
      })
      row.append(name)
      if (stage.slides.length > 1) {
        const chips = document.createElement('div')
        chips.className = 'stage-slides'
        stage.slides.forEach((p, j) => {
          const b = document.createElement('button')
          b.className = 'chip'
          b.textContent = String(j + 1)
          b.title = `Слайд ${j + 1}`
          b.classList.toggle('on', p.id === s.L.slide)
          b.addEventListener('click', () => {
            o.closePops()
            o.turn(p.id)
          })
          chips.append(b)
        })
        row.append(chips)
      }
      pop.append(row)
    })
    if (teacher) {
      const free = document.createElement('label')
      free.className = 'check'
      free.innerHTML = `<input type="checkbox"${s.L.free ? ' checked' : ''}> Ученик может переключать`
      free.querySelector('input')!.addEventListener('change', (e) => board.setFree((e.target as HTMLInputElement).checked))
      pop.append(free)
    }
    setTimeout(() => current?.scrollIntoView({ block: 'nearest' }))
  })

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'PageUp' && e.key !== 'PageDown') return
    if ((e.target as HTMLElement).closest?.('input, textarea, select, .modal') || !may()) return
    e.preventDefault()
    step(e.key === 'PageUp' ? -1 : 1)
  })

  // ---------- notes ----------
  let notes = { on: true, side: 'right' as Side, width: 300, height: 180 }
  try {
    const v = JSON.parse(localStorage.getItem(NOTES_KEY) ?? '{}')
    if (typeof v.on === 'boolean') notes.on = v.on
    if (['right', 'left', 'bottom'].includes(v.side)) notes.side = v.side
    if (Number.isFinite(v.width)) notes.width = v.width
    if (Number.isFinite(v.height)) notes.height = v.height
  } catch {}
  const panel = document.createElement('aside')
  panel.id = 'notes'
  panel.hidden = true
  panel.setAttribute('aria-label', 'Подсказки учителю')
  const grip = document.createElement('div')
  grip.className = 'notes-grip'
  grip.title = 'Потяните, чтобы изменить размер'
  const bar = document.createElement('div')
  bar.className = 'notes-head'
  const title = document.createElement('b')
  const sides: [Side, string, string][] = [
    ['left', icons.dockLeft, 'Подсказки слева'],
    ['bottom', icons.dockBottom, 'Подсказки снизу'],
    ['right', icons.dockRight, 'Подсказки справа'],
  ]
  const sideBtns = sides.map(([side, icon, t]) => btn(icon, t, () => setNotes({ side })))
  bar.append(title, ...sideBtns, btn(icons.close, 'Убрать подсказки', () => setNotes({ on: false })))
  const text = document.createElement('div')
  text.className = 'notes-text'
  panel.append(grip, bar, text)
  if (teacher) app.append(panel)

  function setNotes(patch: Partial<typeof notes>) {
    notes = { ...notes, ...patch }
    try {
      localStorage.setItem(NOTES_KEY, JSON.stringify(notes))
    } catch {}
    place()
  }
  /** Where the panel stands; the board takes the rest */
  function place() {
    const on = teacher && !!board.lesson && notes.on
    const side: Side = innerWidth <= 700 ? 'bottom' : notes.side
    const w = Math.round(Math.max(180, Math.min(notes.width, innerWidth * 0.5)))
    const h = Math.round(Math.max(90, Math.min(notes.height, innerHeight * 0.6)))
    panel.hidden = !on
    panel.dataset.side = side
    app.style.setProperty('--notes-left', on && side === 'left' ? `${w}px` : '0px')
    app.style.setProperty('--notes-right', on && side === 'right' ? `${w}px` : '0px')
    app.style.setProperty('--notes-bottom', on && side === 'bottom' ? `${h}px` : '0px')
    notesBtn.classList.toggle('on', on)
    sideBtns.forEach((b, i) => b.classList.toggle('on', sides[i][0] === notes.side))
    board.resize()
  }
  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault()
    grip.setPointerCapture(e.pointerId)
    const r = panel.getBoundingClientRect()
    const move = (m: PointerEvent) => {
      const side = panel.dataset.side
      if (side === 'bottom') notes.height = r.bottom - m.clientY
      else notes.width = side === 'left' ? m.clientX - r.left : r.right - m.clientX
      place()
    }
    const end = () => {
      grip.removeEventListener('pointermove', move)
      setNotes({})
    }
    grip.addEventListener('pointermove', move)
    grip.addEventListener('pointerup', end, { once: true })
    grip.addEventListener('pointercancel', end, { once: true })
  })
  window.addEventListener('resize', place)

  let shownStage = ''
  function refresh() {
    const s = spot()
    el.hidden = !s || !may()
    if (s) {
      const stage = s.L.stages[s.stage]
      const name = `${s.stage + 1}. ${stage.title}`
      listBtn.innerHTML = '<span></span><i>▾</i>'
      listBtn.querySelector('span')!.textContent = name
      listBtn.title = `${name} — этапы урока`
      count.textContent = `${s.at + 1} / ${s.all.length}`
      prev.disabled = s.at <= 0
      next.disabled = s.at >= s.all.length - 1
      if (teacher) {
        title.textContent = name
        const note = String(blocksOf(s.L.id).blocks[s.stage]?.teacherNote ?? '').trim()
        text.textContent = note || 'К этому этапу заметок нет.'
        text.classList.toggle('empty', !note)
        if (shownStage !== stage.id) text.scrollTop = 0
        shownStage = stage.id
      }
    }
    place()
    refreshList()
  }
  return { el, refresh }
}
