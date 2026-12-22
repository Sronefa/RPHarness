// Browser only: serves workspace files stored in IndexedDB at ./ws/<path>, so the
// live kernel and UI extensions can be loaded as ES modules (with relative imports).
// On Android the same files are real files served by Capacitor instead.
const TYPES = { js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', html: 'text/html', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', mp3: 'audio/mpeg', txt: 'text/plain', md: 'text/plain' };

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

function get(path) {
  return new Promise((res, rej) => {
    const r = indexedDB.open('rpharness-workspace', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onerror = () => rej(r.error);
    r.onsuccess = () => {
      const q = r.result.transaction('files').objectStore('files').get(path);
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    };
  });
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  const base = new URL('./ws/', self.registration.scope);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return;
  const path = decodeURIComponent(url.pathname.slice(base.pathname.length));
  e.respondWith(get(path).then((v) => {
    if (!v) return new Response('not found', { status: 404 });
    const ext = path.split('.').pop().toLowerCase();
    const body = v.b64 != null ? Uint8Array.from(atob(v.b64), (c) => c.charCodeAt(0)) : v.text;
    return new Response(body, { headers: { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' } });
  }));
});
