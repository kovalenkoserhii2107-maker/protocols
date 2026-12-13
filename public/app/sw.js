// Робить журнал застосунком: оболонка інтерфейсу працює швидко й відкривається без мережі.
// Дані (/api/) ніколи не кешуються: завжди свіжі з сервера і лише після входу.
const VERSION = "kp-app-1";
const SHELL = ["/app/", "/app/app.js", "/app/styles.css", "/app/manifest.webmanifest", "/app/icons/icon-192.png", "/app/icons/icon-512.png", "/app/icons/favicon-32.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || !url.pathname.startsWith("/app/")) return;
  // Спершу мережа (щоб оновлення приходили одразу), кеш — коли мережі немає.
  e.respondWith(
    fetch(e.request).then((r) => {
      if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request.mode === "navigate" ? "/app/" : e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request.mode === "navigate" ? "/app/" : e.request))
  );
});
