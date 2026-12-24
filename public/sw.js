/*
 * Voom's offline page, and nothing else.
 *
 * The only thing ever stored is /offline.html, which holds no account data.
 * App pages, API answers, pictures and sign-in are never cached, so nothing
 * private is left on a device after signing out. Only opening an /app page is
 * handled: sign-in, provider callbacks and API calls never pass through here.
 */
const CACHE = "voom-offline-1";
const PAGE = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.add(new Request(PAGE, { cache: "reload", credentials: "omit" }))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
    // The browser asks for the page while this worker starts, so opening pages is no slower.
    .then(() => self.registration.navigationPreload?.enable()).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.mode !== "navigate" || request.method !== "GET" || !new URL(request.url).pathname.startsWith("/app/")) return;
  event.respondWith((async () => {
    try {
      return (await event.preloadResponse) || (await fetch(request));
    } catch (error) {
      const page = await caches.match(PAGE);
      if (page) return page;
      throw error;
    }
  })());
});
