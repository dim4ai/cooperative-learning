// The teacher's list of layers (as in the lesson editor): those of the slide shown, with what is in them.
// For a layer or an object: is it seen by the student, is it pinned, may the student move it.
import { FabricImage, Group, IText, Path, type FabricObject } from 'fabric'
import type { Board, Layer } from './board'
import { icons } from './icons'

type Btn = (icon: string, title: string, on: () => void, cls?: string) => HTMLButtonElement

/** What an object is called in the list */
function labelOf(o: FabricObject): string {
  const ed = (o as { ed?: Record<string, unknown> }).ed ?? {}
  const textIn = (x: FabricObject): string => (x instanceof IText ? x.text : x instanceof Group ? x.getObjects().map(textIn).filter(Boolean).join(' ') : '')
  if (typeof ed.name === 'string' && ed.name) return ed.name
  if (ed.formula) return 'Формула ' + String((ed.formula as { tex?: string }).tex ?? '')
  const text = textIn(o).replace(/\s+/g, ' ').trim()
  if (ed.table) return 'Таблица ' + text
  if (text) return text
  if (o instanceof FabricImage) return 'Картинка'
  if (o instanceof Group) return 'Группа'
  if (o instanceof Path) return (o as { fromLesson?: boolean }).fromLesson ? 'Линия' : 'Линия, запись'
  return 'Фигура'
}

export function layersPanel(o: { board: Board; btn: Btn; popover: (fill: (pop: HTMLElement) => void) => () => void }) {
  const { board, btn } = o
  const expanded = new Set<string>()
  let pop: HTMLElement | null = null

  const flag = (icon: string, title: string, on: boolean, act: () => void, cls = '') => {
    const b = btn(icon, title, act, `edit flag ${cls}`)
    b.classList.toggle('on', on)
    b.setAttribute('aria-pressed', String(on))
    return b
  }
  const eye = (hidden: boolean, act: (on: boolean) => void) =>
    flag(hidden ? icons.eyeOff : icons.eye, hidden ? 'Скрыто от ученика. Показать' : 'Видно ученику. Скрыть', true, () => act(!hidden), hidden ? 'red' : '')
  const lock = (on: boolean, act: (on: boolean) => void) =>
    flag(icons.boardLock, on ? 'Закреплено: не двигается. Открепить' : 'Закрепить, чтобы не двигалось', on, () => act(!on), 'red')
  const hand = (on: boolean, act: (on: boolean) => void) =>
    flag(icons.hand, on ? 'Ученик может двигать. Запретить' : 'Разрешить ученику двигать', on, () => act(!on))
  const arrow = (dir: 1 | -1, id: string, act: () => void) => {
    const b = btn(dir > 0 ? icons.up : icons.down, dir > 0 ? 'На слой выше' : 'На слой ниже', act, 'edit')
    b.disabled = !board.layerBeside(id, dir)
    return b
  }

  function rename(l: Layer, name: HTMLElement) {
    const input = document.createElement('input')
    input.value = l.name
    input.maxLength = 40
    input.className = 'layer-rename'
    name.replaceWith(input)
    input.focus()
    input.select()
    let cancel = false
    input.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Escape') cancel = true
      if (e.key === 'Enter' || e.key === 'Escape') input.blur()
    })
    input.addEventListener('blur', () => {
      const v = input.value.trim()
      if (!cancel && v && v !== l.name) board.patchLayer(l.id, { name: v })
      else refresh()
    })
  }

  function layerRow(l: Layer) {
    const row = document.createElement('div')
    row.className = 'layer'
    row.classList.toggle('on', l.id === board.activeLayer)
    const objs = board.objectsIn(l.id)
    const open = expanded.has(l.id)
    const fold = btn(open ? icons.down : icons.right, open ? 'Свернуть' : 'Показать, что в слое', () => {
      open ? expanded.delete(l.id) : expanded.add(l.id)
      refresh()
    })
    fold.setAttribute('aria-expanded', String(open))
    const name = document.createElement('button')
    name.className = 'layer-name'
    name.title = 'Сделать текущим: новое рисуется в нём. Двойной щелчок — переименовать'
    name.textContent = `${l.name} · ${objs.length}`
    // the first click of a double one redraws the list: count the clicks instead of waiting for dblclick
    name.addEventListener('click', (e) => {
      if (e.detail === 2) return rename(l, name)
      board.setActiveLayer(l.id)
    })
    row.append(fold, name)
    if (board.canvas.getActiveObjects().some((x) => !objs.includes(x as never))) row.append(btn(icons.moveIn, 'Перенести выделенное в этот слой', () => board.moveSelectionToLayer(l.id), 'edit'))
    row.append(
      eye(board.layerConcealed(l), (on) => board.setLayerConcealed(l, on)),
      lock(board.layerPinned(l), (on) => board.setLayerPinned(l, on)),
      ...(board.lesson ? [hand(board.layerDraggable(l), (on) => board.setLayerDraggable(l, on))] : []),
      arrow(1, l.id, () => board.moveLayer(l.id, 1)),
      arrow(-1, l.id, () => board.moveLayer(l.id, -1)),
    )
    const del = btn(icons.trash, 'Удалить слой', () => {
      if (objs.length && !del.dataset.sure) {
        del.dataset.sure = '1'
        del.classList.add('sure')
        del.title = `Удалить вместе с тем, что в нём (${objs.length})? Нажмите ещё раз; вернуть — Ctrl+Z`
        return
      }
      board.deleteLayer(l.id)
    }, 'edit')
    del.disabled = board.layersHere().length < 2
    row.append(del)
    return { row, objs, open }
  }

  const redraw = o.popover((el) => {
    pop = el
    el.classList.add('layers-pop')
    const head = document.createElement('p')
    head.className = 'pop-head'
    head.textContent = board.lesson ? 'Слои этого слайда' : 'Слои'
    el.append(head)
    const picked = board.canvas.getActiveObjects()
    for (const l of board.layersHere().reverse()) {
      const { row, objs, open } = layerRow(l)
      el.append(row)
      if (!open) continue
      if (!objs.length) {
        const none = document.createElement('p')
        none.className = 'empty'
        none.textContent = 'Пусто'
        el.append(none)
      }
      for (const x of objs) {
        const item = document.createElement('div')
        item.className = 'layer item'
        item.classList.toggle('on', picked.includes(x))
        const name = document.createElement('button')
        name.className = 'layer-name'
        name.textContent = labelOf(x).slice(0, 80)
        name.title = name.textContent
        name.addEventListener('click', () => board.pickObject(x))
        item.append(
          name,
          eye(board.concealed(x), (on) => board.setConcealed(x, on)),
          lock(board.pinnedDown(x), (on) => board.setPinned(x, on)),
          ...(board.lesson ? [hand(board.draggable(x), (on) => board.setDraggable(x, on))] : []),
          arrow(1, l.id, () => board.shiftObject(x, 1)),
          arrow(-1, l.id, () => board.shiftObject(x, -1)),
          btn(icons.trash, 'Удалить (вернуть — Ctrl+Z)', () => board.removeObject(x), 'edit'),
        )
        el.append(item)
      }
    }
    const add = document.createElement('button')
    add.className = 'wide edit'
    add.innerHTML = `${icons.plus}<span>Новый слой</span>`
    add.addEventListener('click', () => board.addLayer())
    el.append(add)
  })

  /** Redraws the open list in place: not under someone typing a name, and where it was scrolled to */
  function refresh() {
    if (document.activeElement?.classList.contains('layer-rename')) return
    const at = pop?.scrollTop ?? 0
    redraw()
    if (pop) pop.scrollTop = at
  }
  return refresh
}
