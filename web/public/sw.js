// Cache immutable build assets only. Documents and API requests go to the network.
const assetCache = 'fovea-assets-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) =>
      name.startsWith('simp-md') || (name.startsWith('fovea-assets-') && name !== assetCache)
    ).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin ||
      !/^\/assets\/.+-[\w-]{8}\.(?:js|css|woff2)$/.test(url.pathname)) return;

  event.respondWith((async () => {
    const cache = await caches.open(assetCache);
    const cached = await cache.match(event.request);
    if (cached) return cached;
    const response = await fetch(event.request);
    if (response.ok && !response.redirected) await cache.put(event.request, response.clone()).catch(() => {});
    return response;
  })());
});
