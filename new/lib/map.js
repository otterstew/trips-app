// The route map. The coast and the route are drawn from what the app carries, so it always works;
// with signal, OpenStreetMap's tiles are laid over the coast (toned down by the page) once they have all arrived.
const X = (lon) => (lon + 180) / 360, Y = (lat) => { const r = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2; };
export const tileUrl = (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;

let coast = null;
export async function loadCoast() {
  coast ??= (await import("../data/land.js")).default.split("|").map((r) => {
    let x = 0, y = 0, a = 9, b = 9, c = -9, d = -9;
    const pts = r.split(" ").map((p) => { const [dx, dy] = p.split(","); x += parseInt(dx, 36); y += parseInt(dy, 36); const q = [X(x / 1000), Y(y / 1000)]; a = Math.min(a, q[0]); c = Math.max(c, q[0]); b = Math.min(b, q[1]); d = Math.max(d, q[1]); return q; });
    return { pts, box: [a, b, c, d] };
  });
  return coast;
}

/** Fit the stops into a w × h picture, leaving `pad` {t, r, b, l} clear. Returns {k, x0, y0} in world units per pixel. */
export function fit(stops, w, h, pad = {}, close = 10) {
  const { t = 60, r = 60, b = 60, l = 60 } = pad, xs = stops.map((s) => X(s.lon)), ys = stops.map((s) => Y(s.lat));
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const k = Math.max((Math.max(...xs) - Math.min(...xs)) / Math.max(40, w - l - r), (Math.max(...ys) - Math.min(...ys)) / Math.max(40, h - t - b), 1 / (256 * 2 ** close));
  return { k, x0: cx - k * (l + (w - l - r) / 2), y0: cy - k * (t + (h - t - b) / 2) };
}
const clipEdge = (pts, inside, cut) => { const out = []; for (let i = 0; i < pts.length; i++) { const a = pts[(i || pts.length) - 1], b = pts[i], ia = inside(a), ib = inside(b); if (ia !== ib) out.push(cut(a, b)); if (ib) out.push(b); } return out; };
export function clip(pts, x1, y1, x2, y2) {
  const atX = (x) => (a, b) => [x, a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0])], atY = (y) => (a, b) => [a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]), y];
  for (const [i, c] of [[(p) => p[0] >= x1, atX(x1)], [(p) => p[0] <= x2, atX(x2)], [(p) => p[1] >= y1, atY(y1)], [(p) => p[1] <= y2, atY(y2)]]) { if (!pts.length) break; pts = clipEdge(pts, i, c); }
  return pts;
}
const f = (n) => +n.toFixed(1);
export function landPath(rings, v, w, h) {
  const m = 30, [x1, y1, x2, y2] = [v.x0 - m * v.k, v.y0 - m * v.k, v.x0 + (w + m) * v.k, v.y0 + (h + m) * v.k], out = [];
  for (const r of rings) {
    if (r.box[0] > x2 || r.box[2] < x1 || r.box[1] > y2 || r.box[3] < y1) continue;
    let last = null; const pts = [];
    for (const p of clip(r.pts, x1, y1, x2, y2)) { const q = [f((p[0] - v.x0) / v.k), f((p[1] - v.y0) / v.k)]; if (last && Math.abs(q[0] - last[0]) < 0.6 && Math.abs(q[1] - last[1]) < 0.6) continue; pts.push(q); last = q; }
    if (pts.length > 2) out.push("M" + pts.map((p) => p.join(" ")).join("L") + "Z");
  }
  return out.join("");
}
/** The tiles covering the picture: [{url, x, y, size}], sharp on a phone's screen. */
export function tiles(v, w, h) {
  const z = Math.max(1, Math.min(17, Math.round(Math.log2(1 / (v.k * 256)) + 0.6))), n = 2 ** z, size = 1 / (n * v.k), out = [];
  for (let ty = Math.max(0, Math.floor(v.y0 * n)); ty <= Math.min(n - 1, Math.floor((v.y0 + h * v.k) * n)); ty++)
    for (let tx = Math.floor(v.x0 * n); tx <= Math.floor((v.x0 + w * v.k) * n); tx++) out.push({ url: tileUrl(z, ((tx % n) + n) % n, ty), x: f((tx / n - v.x0) / v.k), y: f((ty / n - v.y0) / v.k), size: f(size + 0.4) });
  return out;
}
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** Names beside the markers, each where it covers the least. */
function labels(pts, w, h) {
  const taken = pts.map((p) => [p.x - 15, p.y - 15, p.x + 15, p.y + 15]), hit = (a) => taken.reduce((n, b) => n + Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1])), 0);
  return pts.map((p) => {
    const wide = p.name.length * 7.6 + 4, tries = [[19, 5, "start"], [-19, 5, "end"], [0, -21, "middle"], [0, 31, "middle"]].map(([dx, dy, a]) => {
      const x = p.x + dx, l = a === "start" ? x : a === "end" ? x - wide : x - wide / 2, box = [l, p.y + dy - 13, l + wide, p.y + dy + 4];
      return { x: f(x), y: f(p.y + dy), a, box, cost: hit(box) + (box[0] < 4 || box[2] > w - 4 ? 4000 : 0) + (box[1] < 4 || box[3] > h - 4 ? 4000 : 0) };
    });
    const best = tries.reduce((a, b) => (b.cost < a.cost ? b : a));
    if (best.cost > 250) return null; // no clear room: the number and the list below say which it is
    taken.push(best.box);
    return best;
  });
}

/** The whole map as an SVG string. stops: [{id, name, lat, lon, leg}] with positions. */
export function mapSvg(stops, w, h, { pad, rings = [], online = false, label = "Map of the route" } = {}) {
  const v = fit(stops, w, h, pad, online ? 10 : stops.length > 1 ? 9 : 7.4), // without the streets, a lone town needs some coast around it to be a map
     at = (lon, lat) => [f((X(lon) - v.x0) / v.k), f((Y(lat) - v.y0) / v.k)];
  const pts = stops.map((s, i) => { const [x, y] = at(s.lon, s.lat); return { x, y, name: s.name, id: s.id, n: s.n ?? i + 1 }; });
  // Two stops in one town: step the later marker aside, so both numbers show.
  for (const [i, p] of pts.entries()) for (const q of pts.slice(0, i)) if (Math.hypot(p.x - q.x, p.y - q.y) < 22) { p.x = f(q.x + 24); p.y = q.y; }
  const line = pts.slice(1).map((b, i) => {
    const a = pts[i], leg = stops[i + 1].leg;
    if (leg?.geo?.length > 1) return `M${a.x} ${a.y}L` + leg.geo.map(([x, y]) => at(x, y).join(" ")).join("L") + `L${b.x} ${b.y}`;
    const bend = leg?.mode === "flight" ? 0.22 : 0.1, mx = (a.x + b.x) / 2 + (b.y - a.y) * bend, my = (a.y + b.y) / 2 - (b.x - a.x) * bend;
    return `M${a.x} ${a.y}Q${f(mx)} ${f(my)} ${b.x} ${b.y}`;
  }).join("");
  const names = labels(pts, w, h);
  return `<svg class="t-map" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}: ${esc(stops.map((s) => s.name).join(", "))}">
<rect width="${w}" height="${h}" fill="var(--sea)"/><path class="t-land" d="${landPath(rings, v, w, h)}"/>
${online ? `<g class="t-tiles" aria-hidden="true">${tiles(v, w, h).map((t) => `<image href="${t.url}" x="${t.x}" y="${t.y}" width="${t.size}" height="${t.size}" preserveAspectRatio="none"/>`).join("")}</g>` : ""}
<path class="t-halo" d="${line}"/><path class="t-line" d="${line}"/>
${pts.map((p, i) => `<g class="t-stop" data-go="stop:${esc(p.id)}"><rect x="${f(p.x - 22)}" y="${f(p.y - 22)}" width="44" height="44" fill="transparent"/><rect class="t-mark" x="${f(p.x - 13)}" y="${f(p.y - 13)}" width="26" height="26" rx="8"/><text class="t-n" x="${p.x}" y="${f(p.y + 5)}">${p.n}</text>${names[i] ? `<text class="t-name" x="${names[i].x}" y="${names[i].y}" text-anchor="${names[i].a}">${esc(p.name)}</text>` : ""}</g>`).join("")}</svg>`;
}
