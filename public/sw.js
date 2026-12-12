/*
 * Morekisi service worker: keeps the counter (till) working without internet.
 *
 * - The counter page is fetched from the network when possible (waiting at most a few seconds on a
 *   weak signal) and otherwise served from the copy saved on this device.
 * - Next.js build files (/_next/static, which never change) are kept once fetched.
 * - Other dashboard pages need the internet; offline they show a short page pointing to the counter.
 * - Signing out (or a session that ended) deletes the saved pages, so the next person on a shared
 *   phone can't open the last shop's till offline.
 * Sales made offline are kept by the counter page itself (localStorage) and sent when back online.
 */
const VERSION = "v1";
const STATIC = `morekisi-static-${VERSION}`;
const PAGES = `morekisi-pages-${VERSION}`;
const OFFLINE_PAGES = ["/app/counter"];
const WAIT_MS = 5000;

const ASSET = /\/_next\/static\/[^"'\s)\\]+/g;

async function savePage(path) {
  const res = await fetch(path, { credentials: "same-origin", cache: "no-store" });
  if (!res.ok || res.redirected || !(res.headers.get("content-type") || "").includes("text/html")) return;
  const html = await res.clone().text();
  await (await caches.open(PAGES)).put(path, res);
  // the scripts and styles the page needs, so it can start offline
  const assets = [...new Set(html.match(ASSET) || [])];
  const cache = await caches.open(STATIC);
  await Promise.all(assets.map(async (a) => (await cache.match(a)) || cache.add(a).catch(() => {})));
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(Promise.all(OFFLINE_PAGES.map((p) => savePage(p).catch(() => {}))));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith("morekisi-") && key !== STATIC && key !== PAGES) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "save-counter") event.waitUntil(savePage("/app/counter").catch(() => {}));
  if (event.data === "forget-pages") event.waitUntil(caches.delete(PAGES));
});

function offlinePage() {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline · Morekisi</title>
<style>body{font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem;color:#111827}a{display:inline-block;margin-top:1rem;background:#047857;color:#fff;padding:.75rem 1.25rem;border-radius:.5rem;text-decoration:none}@media(prefers-color-scheme:dark){body{background:#0a0a0a;color:#f5f5f5}}</style></head>
<body><p style="color:#047857;font-weight:600">Morekisi</p><h1>You're offline</h1><p>This page needs the internet. The counter still works: sales are saved on this phone and sent when you're back online.</p><a href="/app/counter">Open the counter</a></body></html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
}

async function counterPage(request) {
  const url = new URL(request.url);
  const cache = await caches.open(PAGES);
  const network = fetch(request).then(async (res) => {
    if (res.redirected || res.status === 401 || res.status === 403) {
      await caches.delete(PAGES); // signed out: don't keep the till
    } else if (res.ok) {
      await cache.put(url.pathname, res.clone());
    }
    return res;
  });
  network.catch(() => {}); // a failure after the timeout is handled below
  const timeout = new Promise((resolve) => setTimeout(resolve, WAIT_MS, null));
  try {
    const res = await Promise.race([network, timeout]);
    if (res) return res;
  } catch {
    /* no connection */
  }
  const saved = await cache.match(url.pathname, { ignoreVary: true, ignoreSearch: true });
  if (saved) return saved;
  try {
    return await network; // nothing saved yet: keep waiting for the network
  } catch {
    return offlinePage();
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.open(STATIC).then(async (cache) => {
        const hit = await cache.match(request);
        if (hit) return hit;
        const res = await fetch(request);
        if (res.ok) cache.put(request, res.clone());
        return res;
      }),
    );
    return;
  }

  if (request.mode !== "navigate") return;
  if (OFFLINE_PAGES.includes(url.pathname)) {
    event.respondWith(counterPage(request));
    return;
  }
  if (url.pathname === "/login") {
    // signing out lands here: forget the saved till
    event.respondWith(
      fetch(request).then(
        async (res) => (await caches.delete(PAGES), res),
        () => offlinePage(),
      ),
    );
    return;
  }
  if (url.pathname.startsWith("/app")) {
    event.respondWith(fetch(request).catch(() => offlinePage()));
  }
});
