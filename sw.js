const CACHE_NAME = 'infinity-creators-shell-v3';
const SHELL_FILES = [
  './index.html',
  './manifest.webmanifest',
  '/logo/logo.png',
  './INFINITY-CREATORS/shared/css/global.css',
  './INFINITY-CREATORS/shared/js/common.js',
  './INFINITY-CREATORS/shared/js/routes.js',
  './INFINITY-CREATORS/index.html',
  './INFINITY-CREATORS/about.html',
  './INFINITY-CREATORS/contact.html',
  './INFINITY-CREATORS/departments.html'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(SHELL_FILES)));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(names => Promise.all(names.filter(name => name !== CACHE_NAME).map(name => caches.delete(name))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request)
      .then(response => {
        if (response.ok && event.request.url.startsWith(self.location.origin)) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(event.request);
        return cached         || caches.match('./index.html');
      })
  );
});
