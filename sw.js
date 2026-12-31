// Keeps the app on the phone. Bump SHELL when any shell file changes. The coast and towns are big and never change, so
// they sit in a store of their own; map tiles already looked at are kept too, so a route seen at home shows without signal.
const SHELL = "trips-shell-2.1.3", DATA = "trips-data-1", TILES = "trips-tiles", KEEP = 500;
const FILES = ["./", "index.html", "app.js", "lib/format.js", "lib/guard.js", "lib/trip.js", "lib/sync.js", "lib/map.js", "lib/places.js", "lib/passes.js", "design/family.css", "design/trips.css", "manifest.webmanifest", "icon-192.png", "icon-512.png"];
const BIG = ["data/land.js", "data/places.js"];
const fresh = (u) => new Request(u, { cache: "reload" });
async function fill() {
  const c = await caches.open(SHELL), d = await caches.open(DATA);
  for (const u of FILES) if (!(await c.match(u))) await c.add(fresh(u));
  for (const u of BIG) if (!(await d.match(u))) await d.add(fresh(u));
}
self.addEventListener("install", (e) => e.waitUntil((async () => { await caches.delete(SHELL); await fill(); await self.skipWaiting(); })()));
// The browser may clear saved files, so the page asks for ours to be checked each time it opens.
self.addEventListener("message", (e) => { if (e.data === "keep") e.waitUntil(fill().catch(() => {})); });
// Only from our own stores: the old page's may hold an out-of-date copy of this one.
async function saved(req) { for (const n of [SHELL, DATA]) { const hit = await (await caches.open(n)).match(req, { ignoreSearch: true }); if (hit) return hit; } }
// Old saved files go: earlier versions, the page that lived here before ("app-"), and the copies from when this app was at /new/.
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith("app-") || (k.startsWith("trips-shell-") && k !== SHELL) || (k.startsWith("trips-data-") && k !== DATA)) await caches.delete(k);
  const d = await caches.open(DATA); for (const r of await d.keys()) if (new URL(r.url).pathname.startsWith("/new/")) await d.delete(r);
  await self.clients.claim();
})()));
async function tile(req) {
  const c = await caches.open(TILES), hit = await c.match(req.url);
  if (hit) return hit;
  const r = await fetch(req.url, { mode: "cors", credentials: "omit" });
  if (r.ok) { await c.put(req.url, r.clone()); const ks = await c.keys(); for (const k of ks.slice(0, Math.max(0, ks.length - KEEP))) await c.delete(k); }
  return r;
}
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  if (u.hostname === "tile.openstreetmap.org") return e.respondWith(tile(e.request));
  if (/^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) return e.respondWith(saved(e.request).then((hit) => hit || fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(DATA).then((c) => c.put(e.request, copy)); } return r; })));
  if (u.origin === location.origin && /^\/(old|new)\//.test(u.pathname)) return; // the old page looks after itself
  if (u.origin !== location.origin) return; // trips themselves are kept by the page, not here
  if (BIG.some((b) => u.pathname.endsWith("/" + b))) return e.respondWith(saved(e.request).then((hit) => hit || fetch(e.request)));
  // Network first, so a published change shows on the next open; the saved copy is for no signal.
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(SHELL).then((c) => c.put(e.request, copy)); } return r; }).catch(() => saved(e.request).then((hit) => hit || (e.request.mode === "navigate" ? saved("index.html") : Response.error()))));
});
