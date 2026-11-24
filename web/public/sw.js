// Minimal service worker för PWA-installation och snabb start.
// Ingen offline-cache av Markdown-filer eller /api/*-anrop.

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  // Gå alltid direkt mot nätverket — inga dokument cachas offline.
  event.respondWith(fetch(event.request));
});
