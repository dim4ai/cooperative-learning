// Subject tool sets: the slide editor always shows the basic tools, plus a second row for the subject.
import { createContext } from 'react'

export type Toolset = 'math' | 'russian' | 'science' | 'all'
export type ToolsetChoice = 'auto' | Toolset

export const TOOLSETS: Record<Toolset, string> = {
  math: 'Математика',
  russian: 'Русский язык и литература',
  science: 'Физика, химия',
  all: 'Все инструменты',
}

/** The lesson's subject (the «Предмет» field), for the editor's tool set */
export const SubjectContext = createContext('')

/** Tool set by the subject text; unknown or empty — all */
export function toolsetFor(subject: string): Toolset {
  const s = subject.toLowerCase()
  if (/мат|алгеб|геометр|арифм|вероятн/.test(s)) return 'math'
  if (/рус|литер|чтени|письм|грамот/.test(s)) return 'russian'
  if (/физ|хим|естеств|окружающ|природ/.test(s)) return 'science'
  return 'all'
}

const KEY = 'colearn.editor.toolset'
export function loadToolsetChoice(): ToolsetChoice {
  const v = localStorage.getItem(KEY)
  return v === 'math' || v === 'russian' || v === 'science' || v === 'all' ? v : 'auto'
}
export function saveToolsetChoice(v: ToolsetChoice) {
  if (v === 'auto') localStorage.removeItem(KEY)
  else localStorage.setItem(KEY, v)
}
