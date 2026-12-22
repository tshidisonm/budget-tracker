// sw.js — caches the app shell so the app opens offline. The budget itself
// stays locked until an online Google sign-in + PIN (see session.js).
// Requests to Google (sign-in, Drive) are always passed through live.

const CACHE_NAME = 'budget-ledger-v11';
const SHELL_FILES = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './sync.js',
  './debts.js',
  './items.js',
  './session.js',
  './db.js',
  './config.js',
  './drive.js',
  './pin.js',
  './gate.js',
  './manifest.json',
  './sql-wasm.js',
  './sql-wasm.wasm',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_FILES))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Never intercept calls to Google APIs — those need to be live.
  if (url.origin.includes('google') || url.origin.includes('googleapis')) {
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => {
        if (event.request.method === 'GET' && response.ok && url.origin === self.location.origin) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      }).catch(() => cached);
    })
  );
});
