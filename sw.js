// Keeps the app's own files so it opens without a signal. Live data is never cached here.
// Change VERSION when you change any file.
const VERSION = 'gpoe-aurora-v6';
const FILES = ['./', 'app.css', 'app.js', 'engine.js', 'sites.js', 'manifest.webmanifest', 'vendor/leaflet.js', 'vendor/leaflet.css', 'icons/icon-192.png', 'icons/icon-512.png',
  ...['barlow-latin-400', 'barlow-latin-500', 'barlow-latin-600', 'barlow-condensed-latin-600', 'barlow-condensed-latin-700'].map(f => `vendor/fonts/${f}-normal.woff2`)];
self.addEventListener('install', e => e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, {cache: 'reload'})))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('gpoe-aurora') && k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(VERSION), old = await c.match(e.request, {ignoreSearch: true});
    const net = fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; });
    if (!old) return net;
    net.catch(() => {});                                        // weak signal: use the saved copy after 3 seconds
    return Promise.race([net.catch(() => old), new Promise(r => setTimeout(() => r(old), 3000))]);
  })());
});
self.addEventListener('notificationclick', e => { e.notification.close(); e.waitUntil(self.clients.matchAll({type: 'window'}).then(w => w[0] ? w[0].focus() : self.clients.openWindow('./'))); });
