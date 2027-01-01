/* Stock Themes service worker.
   - App shell (html/js/css/icons/manifest): served from the cache first, refreshed in the background.
     Bump VERSION when shipping a front-end change: the new worker installs, takes over right away
     (skipWaiting + clients.claim) and the page shows a "New version – refresh" toast.
   - Data (data/*.json): network first, cache fallback, so the site still opens offline with the last data.
     When a data file comes from the cache the page is told, and shows an "offline" banner.
   - Never cached: the Cloudflare Worker API (any non-GET request, any *.workers.dev host). */
const VERSION = 'v7';
const SHELL = `st-shell-${VERSION}`;
const DATA = 'st-data';
const CDN = 'st-cdn';
const SHELL_FILES = [
  './', 'index.html', 'app.js', 'styles.css', 'css/extras.css', 'manifest.webmanifest',
  'js/extras.js', 'js/portfolio.js', 'js/practice.js', 'js/lessons.js', 'js/calendar.js',
  'js/alerts.js', 'js/news.js', 'css/alerts-news.css', 'js/debate-core.js', 'js/debate.js', 'css/debate.css',
  'js/weekly.js', 'css/weekly.css', 'js/research.js', 'css/research.css',
  'js/portfolio-import.js', 'css/portfolio-import.css',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon-180.png',
];
const CDN_HOSTS = ['cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];
const MAX_DETAIL_FILES = 150;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    // One by one, so a single missing file doesn't block the install.
    await Promise.all(SHELL_FILES.map((u) => cache.add(new Request(u, { cache: 'reload' })).catch(() => null)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('st-shell-') && k !== SHELL).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'skipWaiting') self.skipWaiting();
});

async function notify(clientId, msg) {
  try {
    const list = clientId ? [await self.clients.get(clientId)] : await self.clients.matchAll({ type: 'window' });
    list.filter(Boolean).forEach((c) => c.postMessage(msg));
  } catch (e) { /* ignore */ }
}

async function trimCache(name, max) {
  const cache = await caches.open(name);
  const keys = await cache.keys();
  const details = keys.filter((r) => r.url.includes('/data/stocks/'));
  for (let i = 0; i < details.length - max; i++) await cache.delete(details[i]);
}

async function networkFirstData(event) {
  const req = event.request;
  const cache = await caches.open(DATA);
  try {
    const res = await fetch(req);
    if (res.ok) {
      cache.put(req.url, res.clone()).then(() => trimCache(DATA, MAX_DETAIL_FILES)).catch(() => null);
      return res;
    }
    throw new Error('HTTP ' + res.status);
  } catch (err) {
    const hit = await cache.match(req.url);
    if (hit) {
      notify(event.clientId, { type: 'st-offline-data', url: req.url });
      return hit;
    }
    throw err;
  }
}

async function shellCacheFirst(event) {
  const req = event.request;
  const cache = await caches.open(SHELL);
  const key = req.mode === 'navigate' ? 'index.html' : req;
  const hit = await cache.match(key, { ignoreSearch: req.mode === 'navigate' });
  const refresh = fetch(req).then((res) => {
    if (res.ok && res.type === 'basic') cache.put(key, res.clone());
    return res;
  });
  if (hit) {
    event.waitUntil(refresh.catch(() => null));
    return hit;
  }
  return refresh;
}

async function cdnCacheFirst(req) {
  const cache = await caches.open(CDN);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
  return res;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;                       // Worker API POSTs: straight to the network
  const url = new URL(req.url);
  if (url.hostname.endsWith('workers.dev')) return;      // never cache the Worker API (GETs included)
  if (url.origin === self.location.origin) {
    const scope = new URL(self.registration.scope);
    if (!url.pathname.startsWith(scope.pathname)) return;
    if (url.pathname.includes('/data/') && url.pathname.endsWith('.json')) { event.respondWith(networkFirstData(event)); return; }
    if (url.pathname.endsWith('/sw.js')) return;
    event.respondWith(shellCacheFirst(event));
    return;
  }
  if (CDN_HOSTS.includes(url.hostname)) event.respondWith(cdnCacheFirst(req));
});
