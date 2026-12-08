// Lessons with a class are paused for now: the screens stay as they are to look at, but nothing they do reaches
// the server — its fetches are stopped here and the socket never connects (socket.ts). To bring them back:
// VITE_CLASS_LESSONS=on (.env on dev; the build's env in .github/workflows/deploy.yml for co-learn.ru)
export const PAUSED = import.meta.env.VITE_CLASS_LESSONS !== 'on';

const API = import.meta.env.VITE_API_URL as string;

/** fetch() to the API answers «unavailable» in the page, but for what only reads public things (allowed) */
export function holdNetwork(allowed: (method: string, path: string) => boolean = () => false) {
  if (!PAUSED) return;
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!API || !url.startsWith(API)) return realFetch(input, init);
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (allowed(method, url.slice(API.length).split('?')[0])) return realFetch(input, init);
    return new Response(JSON.stringify({ error: 'paused' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
  };
}

export function PausedBanner() {
  if (!PAUSED) return null;
  return (
    <div role="status" data-testid="paused-banner" style={{
      position: 'fixed', top: 12, left: '50%', transform: 'translateX(-50%)', zIndex: 10000,
      background: '#fff4dc', color: '#7a5417', border: '1px solid #e8c787', borderRadius: 6,
      padding: '8px 16px', fontFamily: 'sans-serif', fontSize: 14, boxShadow: '0 2px 8px rgba(0,0,0,0.08)',
    }}>Временно функции недоступны</div>
  );
}
