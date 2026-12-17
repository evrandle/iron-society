const cacheName = "iron-shell-v1";
self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("message", event => {
  if (event.data?.type !== "prepare") return;
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await Promise.allSettled([cache.add("/home"), ...event.data.assets.filter(url => new URL(url).origin === self.location.origin && new URL(url).pathname.startsWith("/_next/static/")).map(url => cache.add(url))]);
    event.ports[0]?.postMessage(true);
  })());
});
self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== "GET") return;
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(fetch(event.request).then(async response => {
      if (response.ok) await (await caches.open(cacheName)).put(event.request,response.clone());
      return response;
    }).catch(() => caches.match(event.request)));
  } else if (event.request.mode === "navigate" && /^\/train\/session\/[a-f\d-]+$/.test(url.pathname)) {
    event.respondWith(fetch(event.request).catch(() => caches.match("/home")));
  }
});
