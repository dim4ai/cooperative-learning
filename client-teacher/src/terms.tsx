// The teachers' agreement (an offer, with the commission to process the students' data): no lesson is held
// without accepting it. TERMS_VERSION is its edition, the same as in server/src/index.ts — see there
export const TERMS_VERSION = '2026-12-06';

const HOME = location.hostname.endsWith('.cz.d4-space.ru') ? 'https://landing.co-learn.cz.d4-space.ru/' : 'https://co-learn.ru/';
export const TERMS_URL = `${HOME}terms.html`;

export function TermsCheckbox({ checked, onChange, width = 240 }: { checked: boolean; onChange: (v: boolean) => void; width?: number }) {
  return (
    <label data-testid="terms-checkbox" style={{
      display: 'flex', gap: 8, alignItems: 'flex-start', width, maxWidth: '100%', boxSizing: 'border-box',
      fontSize: 13, color: '#555', lineHeight: 1.4, cursor: 'pointer', fontFamily: 'sans-serif',
    }}>
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} style={{ marginTop: 2, flex: 'none' }} />
      <span>Я принимаю <a href={TERMS_URL} target="_blank" rel="noopener">соглашение для учителей</a></span>
    </label>
  );
}
