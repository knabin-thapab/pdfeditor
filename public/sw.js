const CACHE_NAME = 'nabin-workspace-v3';
const PRESERVED_CACHES = new Set([CACHE_NAME, 'nabin-fonts-v1', 'nabin-ocr-v1']);
const APP_SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icon.svg',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/apple-touch-icon.png',
  '/pdf.worker.min.mjs',
];

function shouldSkipAppCache(url) {
  const p = url.pathname;
  // Never cache API endpoints, Vite dev server modules, source files, or HMR endpoints
  if (
    p.startsWith('/api/') ||
    p.startsWith('/@') ||
    p.startsWith('/node_modules/') ||
    p.startsWith('/src/') ||
    p.includes('.hot-update.') ||
    url.search.includes('v=') ||
    url.search.includes('t=')
  ) {
    return true;
  }
  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(APP_SHELL).catch(() => undefined);
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => !PRESERVED_CACHES.has(k))
          .map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.headers.has('range')) return;

  const url = new URL(request.url);

  // Cache Google Fonts stylesheets & files for offline typography
  if (url.origin === 'https://fonts.googleapis.com' || url.origin === 'https://fonts.gstatic.com') {
    event.respondWith(
      caches.open('nabin-fonts-v1').then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        try {
          const res = await fetch(request);
          if (res.ok) cache.put(request, res.clone());
          return res;
        } catch {
          return cached || Response.error();
        }
      })
    );
    return;
  }

  // Cache Tesseract.js OCR engine & language traineddata for offline scans after first download
  if (
    url.origin === 'https://cdn.jsdelivr.net' ||
    url.origin === 'https://tessdata.projectnaptha.com' ||
    url.origin === 'https://unpkg.com'
  ) {
    if (
      url.pathname.includes('tesseract') ||
      url.pathname.includes('.traineddata') ||
      url.pathname.endsWith('.wasm')
    ) {
      event.respondWith(
        caches.open('nabin-ocr-v1').then(async (cache) => {
          const cached = await cache.match(request);
          if (cached) return cached;
          try {
            const res = await fetch(request);
            if (res.ok) cache.put(request, res.clone());
            return res;
          } catch {
            return cached || Response.error();
          }
        })
      );
      return;
    }
  }

  // Only handle same-origin requests
  if (url.origin !== self.location.origin) return;

  // Never cache dev-server module graphs / transient requests
  if (shouldSkipAppCache(url)) return;

  // Navigation requests: network first with cached shell fallback
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          return cached || (await caches.match('/index.html')) || Response.error();
        })
    );
    return;
  }

  // Static app assets: stale-while-revalidate for fast offline-first load
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(request);
      const networkFetch = fetch(request)
        .then((res) => {
          if (res.ok && res.type === 'basic') cache.put(request, res.clone());
          return res;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});
