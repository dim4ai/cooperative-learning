// «Этапы из урока…»: pick blocks of another lesson file (e.g. from the review collection) to insert.
import { useEffect, useState } from 'react'
import type { LessonBlock, Scene } from './types'
import { BLOCK_LABELS } from './types'
import type { LoadedLesson, Media } from './lessonFile'
import { thumbnail } from './slides/scene'

interface Props {
  source: LoadedLesson & { fileName: string }
  /** where the blocks will go, for the button hint */
  after: string | null
  onInsert: (blocks: LessonBlock[]) => void
  onClose: () => void
}

export function ImportDialog({ source, after, onInsert, onClose }: Props) {
  const { blocks } = source.lesson
  // a one-block file (the review collection) — that block is what's wanted
  const [picked, setPicked] = useState<Set<string>>(() => new Set(blocks.length === 1 ? [blocks[0].id] : []))

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [onClose])

  function toggle(id: string) {
    setPicked(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const all = picked.size === blocks.length
  const title = source.lesson.meta.title || source.fileName

  return (
    <div role="dialog" aria-modal="true" aria-label="Этапы из урока" data-testid="import-dialog"
      onKeyDown={e => e.stopPropagation()}
      onPointerDown={e => { if (e.target === e.currentTarget) onClose() }}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 16 }}>
      <div style={{ background: '#fff', borderRadius: 8, width: 720, maxWidth: '100%', maxHeight: '100%', display: 'flex', flexDirection: 'column', boxShadow: '0 8px 32px rgba(0,0,0,.3)', color: '#1f2937' }}>
        <div style={{ padding: '14px 18px', borderBottom: '1px solid #e5e7eb' }}>
          <div style={{ fontWeight: 600 }}>Этапы из урока «{title}»</div>
          <div style={{ fontSize: 12, color: '#6b7280', marginTop: 2 }}>
            Отметьте этапы — они встанут {after ? `после этапа «${after}»` : 'в конец урока'} как независимая копия, вместе со слайдами и картинками.
          </div>
        </div>
        <div style={{ padding: 12, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
          {blocks.length === 0 && <div style={{ color: '#6b7280', padding: 12 }}>В этом уроке нет этапов.</div>}
          {blocks.map(b => {
            const on = picked.has(b.id)
            return (
              <label key={b.id} data-testid="import-block" style={{
                display: 'flex', gap: 10, padding: 10, borderRadius: 6, cursor: 'pointer',
                border: `1px solid ${on ? '#4a90e2' : '#e5e7eb'}`, background: on ? '#eff6ff' : '#fff',
              }}>
                <input type="checkbox" checked={on} onChange={() => toggle(b.id)} style={{ marginTop: 3 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 11, color: '#6b7280', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                    {BLOCK_LABELS[b.type]} · {b.duration} мин{b.slides?.length ? ` · ${b.slides.length} ${b.type === 'group' ? 'сл.' : 'л.'}` : ''}
                  </div>
                  <div style={{ fontSize: 14, fontWeight: 500 }}>{b.title}</div>
                  {'task' in b && b.task && (
                    <div style={{ fontSize: 12, color: '#4b5563', whiteSpace: 'pre-line', maxHeight: 54, overflow: 'hidden', marginTop: 2 }}>{b.task}</div>
                  )}
                  {!!b.slides?.length && (
                    <div style={{ display: 'flex', gap: 6, marginTop: 6, overflowX: 'auto' }}>
                      {b.slides.map(s => <Thumb key={s.id} scene={s} media={source.media} />)}
                    </div>
                  )}
                </div>
              </label>
            )
          })}
        </div>
        <div style={{ padding: '12px 18px', borderTop: '1px solid #e5e7eb', display: 'flex', alignItems: 'center', gap: 8 }}>
          {blocks.length > 1 && (
            <button type="button" onClick={() => setPicked(all ? new Set() : new Set(blocks.map(b => b.id)))}
              style={{ padding: '6px 10px', borderRadius: 5, border: 'none', background: 'transparent', color: '#4a90e2' }}>
              {all ? 'Снять все' : 'Выбрать все'}
            </button>
          )}
          <div style={{ flex: 1 }} />
          <button type="button" onClick={onClose} style={{ padding: '6px 14px', borderRadius: 5, border: '1px solid #d1d5db', background: '#fff' }}>Отмена</button>
          <button type="button" data-testid="import-insert" disabled={!picked.size}
            onClick={() => onInsert(blocks.filter(b => picked.has(b.id)))}
            style={{ padding: '6px 14px', borderRadius: 5, border: 'none', background: '#4a90e2', color: '#fff', opacity: picked.size ? 1 : 0.5 }}>
            Вставить{picked.size > 1 ? ` (${picked.size})` : ''}
          </button>
        </div>
      </div>
    </div>
  )
}

function Thumb({ scene, media }: { scene: Scene; media: Media }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    thumbnail(scene, media).then(url => { if (alive) setSrc(url) }).catch(() => {})
    return () => { alive = false }
  }, [scene, media])
  const box: React.CSSProperties = { width: 128, height: 72, flexShrink: 0, border: '1px solid #e5e7eb', borderRadius: 3 }
  return src ? <img src={src} alt="" style={{ ...box, display: 'block' }} /> : <div style={{ ...box, background: scene.background }} />
}
