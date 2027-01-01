// Keeps the app's own files on the phone so it opens offline. Market data and news are fetched
// by the app itself (and saved on the device), so they are not cached here.
const CACHE = 'invest-tracker-2027-01-02-quickadd1';
const CORE = ['./', 'index.html', 'styles.css', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('invest-tracker-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const url = new URL(req.url); if (url.origin !== location.origin || !url.pathname.startsWith(new URL('./', self.registration.scope).pathname)) return;
  if (url.pathname.includes('/data/')) return; // local market data while developing
  // app files: answer from the phone first, refresh in the background when online
  e.respondWith(caches.open(CACHE).then(async c => {
    const key = req.mode === 'navigate' ? 'index.html' : req;
    const hit = await c.match(key, { ignoreSearch: true });
    const net = fetch(req.mode === 'navigate' ? 'index.html' : req.url, { cache: 'no-cache' }).then(res => { if (res && res.ok) c.put(key, res.clone()); return res; }).catch(() => null);
    if (hit) { e.waitUntil(net); return hit; }
    const res = await net; return res || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
  }));
});
