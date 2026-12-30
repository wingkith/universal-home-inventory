/**
 * Service Worker — Offline-first app shell caching so the inventory & shopping list
 * open instantaneously even inside a basement supermarket with no mobile signal.
 */
const CACHE_NAME = 'uhi-pwa-v2.3.0';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './config.js',
  './icons/app-icon.svg',
  './src/styles/tokens.css',
  './src/styles/app.css',
  './src/app.js',
  './src/views/modals.js',
  './src/lib/icons.js',
  './src/lib/theme.js',
  './src/lib/barcodeDecoder.js',
  './src/lib/domain.js',
  './src/lib/xlsxExport.js',
  './src/lib/api.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Only cache same-origin app assets; never intercept Google OAuth or GAS API calls
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
