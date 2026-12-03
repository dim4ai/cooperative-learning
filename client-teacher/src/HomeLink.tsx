// The way back to the main page co-learn.ru: top right, on the screens before a lesson or a file is open
export function HomeLink() {
  return (
    <a href="https://co-learn.ru/" data-testid="home-link" style={{
      position: 'fixed', top: 12, right: 16, zIndex: 20, fontSize: 14, fontFamily: 'sans-serif',
      color: '#4a6a8a', textDecoration: 'none', padding: '4px 8px', borderRadius: 6, background: 'rgba(255,255,255,0.6)',
    }}>← На главную</a>
  );
}
