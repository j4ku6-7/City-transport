'use strict';
// City Transport's service worker: keeps the game's files, so that the game served from a web address (GitHub Pages)
// runs with no connection too, as an app on a phone's home screen. Every file is fetched fresh while online (the
// browser's own cache makes that cheap when nothing changed) and the copy kept; offline, or with the network too
// slow to answer, the kept copy is used. A city's map is kept once it has been played, so each city played once
// online plays offline after. (Registered at the end of index.html: not in the Android app, whose files come with it,
// nor in a page opened as a file.)
const CACHE = 'city-transport';
const SLOW = 5000;               // ms to wait for the network before using the kept copy

// installed: the page kept at once, and everything it names (its scripts, styles, icons, the list of cities), so a
// first visit leaves the game ready to start offline
self.addEventListener('install', (e) => e.waitUntil((async () => {
  try {
    const cache = await caches.open(CACHE), res = await fetch('./', { cache: 'no-cache' });
    if (res.ok) {
      const html = await res.clone().text();
      await cache.put('./', res);
      const urls = new Set([...html.matchAll(/(?:src|href)="([^"#?:]+)"/g)].map((m) => m[1]));
      await Promise.all([...urls].map((u) => cache.add(u).catch(() => { /* kept when next fetched */ })));
    }
  } catch { /* offline: files are kept as they're fetched */ }
  await self.skipWaiting();
})()));
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  // (only the game's own files: never the save server's answers, nor anything from elsewhere)
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/api/')) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const net = fetch(req).then((res) => {
      if (res.ok && res.type === 'basic') cache.put(req, res.clone()).catch(() => { /* full: served all the same */ });
      return res;
    });
    const first = await Promise.race([net.catch(() => 'down'), new Promise((r) => setTimeout(r, SLOW, 'slow'))]);
    if (first !== 'down' && first !== 'slow') return first;
    // (the page itself, asked for by any address: the game's start, or index.html with a query)
    const kept = await cache.match(req, { ignoreSearch: req.mode === 'navigate' })
      || (req.mode === 'navigate' && (await cache.match('./') || await cache.match('index.html')));
    return kept || net;
  })());
});
