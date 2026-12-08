// Copying blocks (этапы) from another lesson into this one: an independent copy, no link back.
// New ids for blocks, slides and objects (the same review block may be taken twice); media come
// along, renamed when the name is taken by a different file.
import type { LessonBlock } from './types'
import { sceneMediaNames, mapObjects } from './slides/model'
import { uniqueName, type Media } from './lessonFile'
import { nanoid } from './nanoid'

async function sameBytes(a: Blob, b: Blob): Promise<boolean> {
  if (a === b) return true
  if (a.size !== b.size) return false
  const [x, y] = await Promise.all([a.arrayBuffer(), b.arrayBuffer()])
  const u = new Uint8Array(x), v = new Uint8Array(y)
  for (let i = 0; i < u.length; i++) if (u[i] !== v[i]) return false
  return true
}

/** Blocks ready to insert, plus the media to add to the lesson */
export async function copyBlocks(picked: LessonBlock[], from: Media, into: Media): Promise<{ blocks: LessonBlock[]; media: Media }> {
  const taken: Media = { ...into }
  const added: Media = {}
  const rename: Record<string, string> = {}

  const names = new Set<string>()
  for (const b of picked) {
    for (const a of b.attachments) names.add(a.name)
    for (const s of b.slides ?? []) for (const n of sceneMediaNames(s.objects)) names.add(n)
  }
  for (const name of names) {
    const blob = from[name]
    if (!blob) continue // missing in the source file: the reference stays, as it was there
    if (taken[name] && (await sameBytes(taken[name], blob))) continue
    const fresh = taken[name] ? uniqueName(name, taken) : name
    taken[fresh] = blob
    added[fresh] = blob
    if (fresh !== name) rename[name] = fresh
  }
  const ren = (n: string) => rename[n] ?? n

  const ids = new Map(picked.map(b => [b.id, nanoid()]))
  const blocks = picked.map(src => {
    const b = structuredClone(src) as LessonBlock & { boardsFrom?: string[] }
    b.id = ids.get(src.id)!
    b.attachments = b.attachments.map(a => ({ ...a, name: ren(a.name) }))
    b.slides = (b.slides ?? []).map(s => ({
      ...s,
      id: nanoid(),
      objects: mapObjects(s.objects, o => ({ ...o, uid: nanoid(), ...(o.mediaName ? { mediaName: ren(o.mediaName) } : {}) })),
    }))
    // boards of earlier blocks: keep only those copied along
    if (b.boardsFrom) {
      b.boardsFrom = b.boardsFrom.filter(id => ids.has(id)).map(id => ids.get(id)!)
      if (!b.boardsFrom.length) delete b.boardsFrom
    }
    return b as LessonBlock
  })
  return { blocks, media: added }
}
