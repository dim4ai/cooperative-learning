// The way back to the main page co-learn.ru, at the bottom of the left column (on dev, the dev copy of the landing).
// With unsaved changes it asks first, in Russian: save and go, go without saving, or stay.
// (Closing the tab or reloading is asked by the browser itself, in its own words.)
import { useState } from 'react'

const HOME = location.hostname.endsWith('.cz.d4-space.ru') ? 'https://landing.co-learn.cz.d4-space.ru/' : 'https://co-learn.ru/'

/** Set when the user already agreed to leave: the page's «leave the site?» check stands aside */
export let leavingOnPurpose = false

function go() {
  leavingOnPurpose = true
  location.href = HOME
}

export function HomeLink({ dirty, save }: { dirty: boolean; save: () => Promise<boolean> }) {
  const [asking, setAsking] = useState(false)
  const [saving, setSaving] = useState(false)
  return (
    <>
      <a href={HOME} data-testid="home-link" onClick={e => { if (dirty) { e.preventDefault(); setAsking(true) } else leavingOnPurpose = true }} style={{
        fontSize: 12, fontFamily: 'sans-serif', color: '#888', textDecoration: 'none', padding: '4px 8px',
      }}>← На главную</a>
      {asking && (
        <div onMouseDown={e => { if (e.target === e.currentTarget) setAsking(false) }} data-testid="leave-dialog"
          onKeyDown={e => { if (e.key === 'Escape') setAsking(false) }}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.35)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div role="dialog" aria-label="Уйти на главную?" style={{
            background: '#fff', borderRadius: 8, padding: '20px 24px', width: 500, fontFamily: 'sans-serif', boxShadow: '0 10px 40px rgba(0,0,0,.25)',
          }}>
            <div style={{ fontSize: 17, fontWeight: 600, color: '#111827', marginBottom: 8 }}>Уйти на главную?</div>
            <div style={{ fontSize: 14, color: '#4b5563', marginBottom: 18 }}>
              В уроке есть несохранённые изменения. Черновик останется в этом браузере, но лучше сохранить урок в файл.
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
              <button autoFocus onClick={() => setAsking(false)} style={btn('#fff', '#374151')}>Остаться</button>
              <button onClick={go} data-testid="leave-nosave" style={btn('#fff', '#b91c1c')}>Уйти без сохранения</button>
              <button disabled={saving} data-testid="leave-save" style={btn('#4a90e2', '#fff')}
                onClick={async () => { setSaving(true); const ok = await save(); setSaving(false); if (ok) go() }}>
                {saving ? 'Сохраняю…' : 'Сохранить и уйти'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

const btn = (bg: string, color: string): React.CSSProperties => ({
  padding: '7px 14px', borderRadius: 6, fontSize: 14, cursor: 'pointer', background: bg, color,
  border: bg === '#fff' ? '1px solid #d1d5db' : 'none',
})
