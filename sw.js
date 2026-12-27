/* Hält die App-Dateien für Starts ohne Netz bereit. Aufgaben kommen immer vom Server. */
try { importScripts('version.js'); } catch (e) {}
const NAME = 'hausmeister-' + String(self.APP_VERSION || 'app').replace(/\s+/g, '').toLowerCase();
const DATEIEN = ['./', 'index.html', 'style.css', 'version.js', 'config.js', 'kern.js', 'demo.js', 'app.js', 'manifest.webmanifest', 'icon-192.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(NAME).then(c => c.addAll(DATEIEN.map(d => new Request(d, { cache: 'reload' })))));
  self.skipWaiting();
});
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('hausmeister-') && n !== NAME).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.search) return;
  // Immer beim Server nachfragen (kostet bei unveränderten Dateien fast nichts), nur ohne Netz aus dem Speicher
  e.respondWith(fetch(url.href, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const k = r.clone(); e.waitUntil(caches.open(NAME).then(c => c.put(e.request, k))); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || Response.error())));
});
