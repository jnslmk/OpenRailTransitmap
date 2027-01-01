const CACHE = 'openrail-offline-v4';
const offlineUrl = new URL('offline.html', self.registration.scope).href;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.add(offlineUrl)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('openrail-offline-') && key !== CACHE)
            .map((key) => caches.delete(key)),
        ),
      ),
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  // A history navigation can reuse HTML that points to bundles removed by a deploy.
  event.respondWith(
    fetch(event.request, { cache: 'no-cache' }).catch(() => caches.match(offlineUrl)),
  );
});
