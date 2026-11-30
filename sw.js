const CACHE_NAME = 'babel-hub-v40';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/styles.css',
  './assets/icon.svg',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/wallpapers/spring.jpg',
  './assets/wallpapers/summer.jpg',
  './assets/wallpapers/autumn.jpg',
  './assets/wallpapers/winter.jpg',
  './assets/wallpapers/starry.jpg',
  './src/app.js',
  './src/config.js',
  './src/core/categories.js',
  './src/core/dataImport.js',
  './src/core/db.js',
  './src/core/preview.js',
  './src/core/qr.js',
  './src/core/crypto.js',
  './src/i18n/index.js',
  './src/i18n/fr.js',
  './src/i18n/en.js',
  './src/auth/auth.js',
  './src/storage/provider.js',
  './src/storage/oauthPopup.js',
  './src/storage/localFileProvider.js',
  './src/storage/googleDriveProvider.js',
  './src/storage/kDriveProvider.js',
  './src/storage/oneDriveProvider.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.addAll(APP_SHELL.map((url) => new Request(url, { cache: 'reload' })))
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const isCodeOrDoc =
    request.mode === 'navigate' ||
    url.pathname.endsWith('.html') ||
    url.pathname.endsWith('.js') ||
    url.pathname.endsWith('.css') ||
    url.pathname.endsWith('/');

  if (isCodeOrDoc) {
    const netReq =
      request.mode === 'navigate'
        ? request
        : new Request(request.url, { cache: 'no-cache' });
    event.respondWith(
      fetch(netReq)
        .then((response) => {
          if (response && response.status === 200) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        })
        .catch(() => caches.match(request))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const fetchPromise = fetch(request)
        .then((response) => {
          if (response && response.status === 200) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        })
        .catch(() => cached);

      return cached || fetchPromise;
    })
  );
});
