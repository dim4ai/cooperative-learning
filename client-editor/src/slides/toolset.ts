// Subject tool sets: the slide editor always shows the basic tools, plus a second row for the subject.
import { createContext } from 'react'

export type Toolset = 'math' | 'russian' | 'science' | 'all'
export type ToolsetChoice = 'auto' | Toolset

export const TOOLSETS: Record<Toolset, string> = {
  math: 'Математика',
  russian: 'Русский, литература',
  science: 'Физика, химия',
  all: 'Все',
}

/** A set picked by hand in this lesson; it holds while the subject stays the same */
export interface ToolsetPick { subject: string; set: Toolset }

/** The lesson's subject (the «Предмет» field) and the hand-picked set, for the editor's tool row */
export const SubjectContext = createContext<{ subject: string; pick: ToolsetPick | null; setPick: (p: ToolsetPick | null) => void }>({
  subject: '', pick: null, setPick: () => {},
})

/** Tool set by the subject text, any case; unknown or empty — all */
export function toolsetFor(subject: string): Toolset {
  const s = subject.toLowerCase()
  if (/мат|алгеб|геометр|арифм|вероятн/.test(s)) return 'math'
  if (/рус|литер|чтени|письм|грамот/.test(s)) return 'russian'
  if (/физик|хим|естеств|окружающ|природ|биолог|географ|астроном/.test(s)) return 'science'
  return 'all'
}

/** Main school subjects for the «Предмет» picker */
export const SUBJECTS = [
  'Математика', 'Алгебра', 'Геометрия', 'Русский язык', 'Литература', 'Литературное чтение',
  'Окружающий мир', 'Физика', 'Химия', 'Биология', 'География', 'История', 'Обществознание',
  'Английский язык', 'Информатика', 'Музыка', 'Изобразительное искусство', 'Технология', 'Физическая культура',
]
