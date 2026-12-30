// Finding a town by name, from the list the app carries, so it works with no signal.
const plain = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/['’.]/g, "").replace(/\bsaint\b/g, "st").replace(/[^a-z0-9]+/g, " ").trim();
let list = null;
async function load() {
  if (!list) list = (await import("../data/places.js")).default.split("\n").map((l, rank) => { const [name, country, region, lat, lon] = l.split("|"); return { name, country, region, lat: lat / 1000, lon: lon / 1000, rank, key: plain(name) }; });
  return list;
}
let names = null;
const country = (c) => { try { names ??= new Intl.DisplayNames("en-GB", { type: "region" }); return names.of(c); } catch { return c; } };
const UK = { ENG: "England", SCT: "Scotland", WLS: "Wales", NIR: "Northern Ireland" };
const whereIs = (p) => (p.country === "GB" && UK[p.region] ? UK[p.region] : p.country === "US" && p.region ? `${p.region}, United States` : country(p.country));

/** Up to n places: whole names first, then names that start with it; near the trip beats big. */
export async function findPlaces(q, { near = [], n = 6 } = {}) {
  const [first, ...rest] = String(q).split(","), want = plain(first), then = plain(rest.join(" "));
  if (want.length < 2) return [];
  const all = await load(), hits = [];
  for (const p of all) {
    const whole = p.key === want;
    if (!whole && !p.key.startsWith(want)) continue;
    const where = whereIs(p);
    if (then && !plain(where).includes(then)) continue;
    const far = near.length ? Math.min(...near.map((s) => miles(s, p))) : null;
    hits.push({ name: p.name.replace(/^Saint /, p.country === "GB" || p.country === "JE" ? "St " : "Saint "), where, lat: p.lat, lon: p.lon, score: (whole ? 0 : 6) + Math.log10(p.rank + 10) + (far == null ? 0 : Math.min(6, Math.log10(far + 10) * 2)) });
  }
  return hits.sort((a, b) => a.score - b.score).slice(0, n);
}
/** The same, from Open-Meteo's place search, for what the list doesn't hold (a national park, a village). */
export async function findOnline(q, fetchFn = (...a) => fetch(...a)) {
  const r = await fetchFn(`https://geocoding-api.open-meteo.com/v1/search?count=6&language=en&format=json&name=${encodeURIComponent(q)}`);
  if (!r.ok) return [];
  return ((await r.json()).results ?? []).filter((p) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude)).map((p) => ({ name: String(p.name), where: [p.admin1, p.country].filter(Boolean).join(", "), lat: p.latitude, lon: p.longitude }));
}

export function miles(a, b) {
  const r = Math.PI / 180, x = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 7917.5 * Math.asin(Math.min(1, Math.sqrt(x)));
}
const spot = (s) => `${s.lon.toFixed(5)},${s.lat.toFixed(5)}`;
/** Which two positions a leg was worked out for, so it is asked again only when a stop moves. */
export const legFrom = (a, b) => `${spot(a)};${spot(b)}`;
/** The drive between two stops: miles, minutes and the line of the road (OpenStreetMap's own route service). Null if there's none. */
export async function roadLeg(a, b, fetchFn = (...x) => fetch(...x)) {
  const r = await fetchFn(`https://routing.openstreetmap.de/routed-car/route/v1/driving/${spot(a)};${spot(b)}?overview=simplified&geometries=geojson`);
  if (!r.ok) return null;
  const out = await r.json(), road = out.code === "Ok" && out.routes?.[0];
  if (!road) return null;
  const pts = road.geometry?.coordinates ?? [], step = Math.max(1, Math.ceil(pts.length / 120));
  return { mode: "drive", by: "map", from: legFrom(a, b), mi: Math.round(road.distance / 160.934) / 10, mins: Math.round(road.duration / 60), geo: pts.filter((_, i) => i % step === 0 || i === pts.length - 1).map(([x, y]) => [+x.toFixed(4), +y.toFixed(4)]) };
}
