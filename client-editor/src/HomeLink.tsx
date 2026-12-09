// The way back to the main page co-learn.ru, at the bottom of the left column (on dev, the dev copy of the landing).
// With unsaved changes the browser asks before leaving.
const HOME = location.hostname.endsWith('.cz.d4-space.ru') ? 'https://landing.co-learn.cz.d4-space.ru/' : 'https://co-learn.ru/'

export function HomeLink() {
  return (
    <a href={HOME} data-testid="home-link" style={{
      fontSize: 12, fontFamily: 'sans-serif', color: '#888', textDecoration: 'none', padding: '4px 8px',
    }}>← На главную</a>
  )
}
