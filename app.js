// Trips: plan a trip, change it, and carry it with you. Data work is in lib/; this file draws the screens and handles taps.
// Everything a trip holds is text to be escaped with esc() before it joins any HTML.
import { cleanTrip, cleanThing, KINDS, MODES, safeLink, STATUS, TRAVEL } from "./lib/format.js";
import { banned } from "./lib/guard.js";
import { addDays, clashes, counts, day, daysBetween, daysOf, endOf, guessStop, isTravel, legWords, longDay, newClashes, newId, nextUp, nights, range, replan, stopsOf, toSort, travelInto } from "./lib/trip.js";
import { makeApi, makeSync, memoryStore, merge3, openStore } from "./lib/sync.js";
import { loadCoast, mapSvg } from "./lib/map.js";
import { findOnline, findPlaces, legFrom, miles, roadLeg } from "./lib/places.js";
import { isPhoto, passDb, shrink } from "./lib/passes.js";

const $ = (id) => document.getElementById(id), app = $("app"), sheet = $("sheet");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const local = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} }, del(k) { try { localStorage.removeItem(k); } catch {} } };
const setup = globalThis.TRIPS_PREVIEW ?? {}; // a preview brings its own server (tests/preview)
const KEY = "trips.key", URL_ = "https://uftlxeahciewiitclkbu.supabase.co/functions/v1/trips";
const now = () => (setup.now ? setup.now() : new Date());
const today = () => { const t = now(); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`; };
const clock = () => { const t = now(); return `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`; };

const P = { plan: "M9 4L3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14", days: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4", travel: "M5 16V9l2-4h10l2 4v7zM5 11h14M7 16v3M17 16v3", stays: "M3 19V6M3 15h18v4M21 15v-3a3 3 0 0 0-3-3H9v6", back: "M15 5l-7 7 7 7", edit: "M4 20l4-1L19 8l-3-3L5 16zM14 7l3 3", x: "M6 6l12 12M18 6L6 18", list: "M4 6h16M4 12h16M4 18h16", camera: "M4 8h4l1.5-3h5L16 8h4v11H4zM12 10.5a3 3 0 1 0 0 6 3 3 0 0 0 0-6", more: "M4.5 12h1M11.5 12h1M18.5 12h1", add: "M12 5v14M5 12h14",
  stay: "M3 19V6M3 15h18v4M21 15v-3a3 3 0 0 0-3-3H9v6", flight: "M10.5 13.5L3 11l1.5-1.5 7.5 1 4-4.5c1-1.1 2.8-1.6 3.5-.9s.2 2.5-.9 3.5l-4.5 4 1 7.5L13.5 21 11 14", train: "M7 3h10a2 2 0 0 1 2 2v9a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V5a2 2 0 0 1 2-2zM5 10h14M8 17l-2 4M16 17l2 4M9 13.5h.01M15 13.5h.01", sailing: "M3 15l2 5h14l2-5zM6 15V9h12v6M12 9V4", bus: "M5 4h14v13H5zM5 11h14M8 17v3M16 17v3M8 14h.01M16 14h.01", car: "M5 16V11l2-5h10l2 5v5zM5 11h14M7 16v3M17 16v3" };
const icon = (n) => `<svg class="t-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${P[n] ?? P.plan}"/></svg>`;
const btn = (label, act, cls = "secondary", extra = "") => `<button type="button" class="sr-btn sr-btn-${cls} t-small" data-do="${act}" ${extra}>${esc(label)}</button>`;
const out = (label, href, cls = "secondary") => { const h = safeLink(href); return h ? `<a class="sr-btn sr-btn-${cls} t-small" href="${esc(h)}"${/^http/i.test(h) ? ' target="_blank" rel="noopener"' : ""}>${esc(label)}</a>` : ""; };
const mapsTo = (q) => "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(q);
const status = (s) => `<em class="t-st" data-s="${esc(s)}">${esc(STATUS[s] ?? "")}</em>`;

// ---------- what's loaded ----------
let store = null, sync = null, trips = [], cur = null, view = "trips", sub = null, draft = null, passes = [], coast = null, ob = null;
let state = { waiting: 0, error: null };
const undo = []; // {id, before, after}
const trip = () => trips.find((t) => t.id === cur) ?? null;
const key = () => local.get(KEY) ?? "";

async function load() {
  trips = (await store.all()).filter((r) => r.data).flatMap((r) => { try { return [cleanTrip(r.data)]; } catch { return []; } }).sort((a, b) => a.start.localeCompare(b.start));
}
/** Every change goes through here: tidied, checked, kept on this device, then sent. */
async function commit(next, message, { undoable = true } = {}) {
  const before = trips.find((t) => t.id === next.id) ?? null, after = cleanTrip(next);
  if (banned(after).length) throw new Error("That looks like a passport or card number, so it wasn’t saved.");
  await store_(after.id, after);
  if (undoable) { undo.push({ id: after.id, before, after }); if (undo.length > 30) undo.shift(); }
  if (message) toast(message, undoable);
  legsSoon(after.id);
  return after;
}
async function store_(id, data) { await sync.save(id, data); await load(); sync.sync(); }
async function undoLast() {
  const u = undo.pop();
  if (!u) return;
  const nowIs = trips.find((t) => t.id === u.id) ?? null;
  // Take back only that change, leaving anything since (another device, a drive time) as it is.
  const back = !u.before ? null : !u.after || !nowIs ? u.before : merge3(u.after, u.before, nowIs).trip;
  await store_(u.id, back);
  if (!trip() && cur) go("trips"); else draw();
  toast("Undone");
}

// ---------- the way between stops, filled in when there's signal ----------
let legTimer = null;
function legsSoon(id) { clearTimeout(legTimer); legTimer = setTimeout(() => fillLegs(id), 800); }
const placed = (s) => Number.isFinite(s?.lat) && Number.isFinite(s?.lon);
async function fillLegs(id) {
  if (!navigator.onLine || setup.noRoads) return;
  for (let tries = 0; tries < 30; tries++) {
    const t = trips.find((x) => x.id === id), i = t?.stops.findIndex((b, n) => { const a = t.stops[n - 1]; return n > 0 && placed(a) && placed(b) && b.leg?.by !== "own" && (b.leg?.mode ?? "drive") === "drive" && b.leg?.from !== legFrom(a, b) && !travelInto(t, b.id) && miles(a, b) > 0.5 && miles(a, b) < 1500; });
    if (!t || i < 1) return;
    const a = t.stops[i - 1], b = t.stops[i];
    let leg;
    try { leg = await roadLeg(a, b); } catch { return; }
    const n = trips.find((x) => x.id === id); if (!n) return;
    const same = n.stops.findIndex((s, k) => k && s.id === b.id && placed(s) && placed(n.stops[k - 1]) && legFrom(n.stops[k - 1], s) === legFrom(a, b) && s.leg?.by !== "own");
    if (same > 0) { await store_(id, { ...n, stops: n.stops.map((s, k) => (k === same ? { ...s, leg: leg ?? { mode: "drive", from: legFrom(a, b) } } : s)) }); if (cur === id && !draft && sheet.hidden) draw(true); }
    await new Promise((r) => setTimeout(r, 1200)); // the route service asks for no more than one a second
  }
}
function legText(t, i) {
  const s = t.stops[i], a = t.stops[i - 1], by = travelInto(t, s.id);
  if (by) return [by.title, by.time].filter(Boolean).join(", ");
  const ok = s.leg && (s.leg.by === "own" || !s.leg.from || (placed(a) && placed(s) && s.leg.from === legFrom(a, s))), words = ok ? legWords(s.leg) : "";
  if (words) return s.leg.mode && s.leg.mode !== "drive" ? `${modeName(s.leg.mode)}, ${words}` : words;
  if (ok && s.leg.mode && s.leg.mode !== "drive") return modeName(s.leg.mode);
  return placed(a) && placed(s) && miles(a, s) >= 1 ? `${Math.round(miles(a, s))} mi in a straight line` : "";
}
const modeName = (m) => ({ drive: "Drive", train: "Train", flight: "Flight", sailing: "Sailing", bus: "Bus", walk: "Walk" })[m] ?? "Drive";
/** Stops for the map: a leg's road line only while both its ends are where they were. */
const onMap = (t) => t.stops.map((s, i) => ({ ...s, n: i + 1, leg: s.leg?.geo && t.stops[i - 1] && placed(t.stops[i - 1]) && s.leg.from === legFrom(t.stops[i - 1], s) && !travelInto(t, s.id) ? s.leg : { mode: travelInto(t, s.id)?.kind ?? s.leg?.mode } })).filter(placed);

// ---------- screens ----------
function hashFor(v = view, s = sub) { return v === "trips" ? "#trips" : `#${cur}--${v}${s ? "--" + s : ""}`; }
function go(v, s = null, id = cur) { cur = v === "trips" ? null : id; view = v; sub = s; draft = null; const h = hashFor(); if (location.hash === h) draw(); else location.hash = h; }
let drawnFor = null;
function route() {
  const [id, v, s] = location.hash.slice(1).split("--"), was = cur;
  if (v && trips.some((t) => t.id === id)) { cur = id; view = ["plan", "days", "travel", "stays", "stop", "edit"].includes(v) ? v : "plan"; sub = s ?? null; }
  else { cur = null; view = "trips"; sub = null; }
  if (view !== "edit") draft = null;
  if (cur && cur !== was) { loadPasses(); loadTasks(); }
  closeSheet(); draw();
}
function draw(keep = false) {
  const y = scrollY, t = trip();
  if (!sync) return drawLock();
  if (view !== "trips" && !t) { view = "trips"; cur = null; }
  document.body.classList.toggle("t-trip-open", !!t); document.body.classList.toggle("t-editing", view === "edit");
  document.title = t ? t.name : "Trips";
  $("tabs").hidden = !t; $("add").hidden = !t || view === "edit";
  if (t) $("tabs").innerHTML = `<a class="sr-tab t-only" href="https://openbrain.thewishingstream.com/">${icon("back")}Notes</a><button type="button" class="sr-tab t-only" data-do="trips">${icon("list")}All trips</button>` + [["plan", "Plan"], ["days", "Days"], ["travel", "Travel"], ["stays", "Stays"]].map(([k, n]) => `<button type="button" class="sr-tab" data-do="tab" data-v="${k}"${view === k || (k === "plan" && ["stop", "edit"].includes(view)) ? ' aria-current="page"' : ""}>${icon(k)}${n}</button>`).join("");
  app.innerHTML = { trips: vTrips, plan: vPlan, days: vDays, travel: vTravel, stays: vStays, stop: vStop, edit: vEdit }[view](t);
  fillPictures(); drawMaps();
  const at = view + "|" + cur + "|" + sub;
  if (keep || drawnFor === at) scrollTo(0, y); else { scrollTo(0, 0); if (drawnFor) app.querySelector("h1")?.focus({ preventScroll: true }); }
  drawnFor = at;
}

function vTrips() {
  const t0 = today(), next = trips.filter((t) => endOf(t) >= t0), past = trips.filter((t) => endOf(t) < t0).reverse();
  const card = (t) => { const n = daysBetween(t0, t.start), c = counts(t); return `<button type="button" class="t-trip" data-do="open" data-id="${esc(t.id)}"><div data-cover="${esc(t.id)}" data-map="${esc(t.id)}" data-plain="1"></div><div><h2>${esc(t.name)}</h2><p class="t-sub">${esc(range(t.start, endOf(t), { week: false, year: true }))}, ${nights(c.nights)}${n > 0 ? `. ${n === 1 ? "Tomorrow" : `In ${n} days`}` : endOf(t) >= t0 ? ". Now" : ""}</p></div></button>`; };
  return `<main class="t-page"><header class="t-top"><div><a class="t-home" href="https://openbrain.thewishingstream.com/"><b>ob</b>Notes</a><h1 tabindex="-1">Trips</h1></div>${btn("New trip", "new", "primary")}</header>
${next.length ? `<div class="t-trips">${next.map(card).join("")}</div>` : `<div class="sr-empty"><p class="sr-display">No trips coming up</p><p>Start one with a name, a date and your first stop.</p></div>`}
${past.length ? `<div class="t-in t-sec"><div class="t-head"><h2>Been</h2></div></div><div class="t-trips">${past.map(card).join("")}</div>` : ""}
<div class="t-in">${stateLine()}<p class="t-state">Place names from <a href="https://www.geonames.org/" target="_blank" rel="noopener">GeoNames</a>.</p></div></main>`;
}
function stateLine() {
  const e = state.error, w = state.waiting, n = `${w} trip${w === 1 ? " has changes" : "s have changes"}`;
  const words = e?.status === 401 ? "The key no longer works, so changes stay on this device." : e?.status === 422 ? "Something here looks like a passport or card number, so it hasn’t been sent." : e && w ? `${n} waiting to be sent. They’re safe on this device.` : e ? "No signal. Everything here is saved on this device." : w ? `${n} being sent.` : "Saved on this device and in your private database.";
  return `<p class="t-state" data-now>${esc(words)}${undo.length ? `<br><button type="button" data-do="undo">Undo the last change</button>` : ""}${setup.api ? "" : `<br><button type="button" data-do="lock">${e?.status === 401 ? "Enter the key again" : "Lock and forget on this device"}</button>`}</p>`;
}

function when(t) { const t0 = today(), n = daysBetween(t0, t.start); return n > 1 ? `In ${n} days` : n === 1 ? "Tomorrow" : t0 <= endOf(t) ? `Day ${1 - n} of ${daysBetween(t.start, endOf(t)) + 1}` : ""; }
function vPlan(t) {
  const stops = stopsOf(t), c = counts(t), sort = toSort(t, today()), left = sort.filter((x) => !x.done).length, mapped = t.stops.some(placed);
  return `<main class="t-page t-split"><div class="t-pic"><button type="button" class="t-b back" data-do="trips" aria-label="All trips">${icon("back")}</button><button type="button" class="t-b r" data-do="details" aria-label="Trip details">${icon("more")}</button><div class="t-pict" data-map="${esc(t.id)}"></div></div>
<div class="t-in"><h1 class="t-place" tabindex="-1">${esc(t.name)}</h1><p class="t-sub">${esc(range(t.start, endOf(t), { week: false }))}, ${nights(c.nights)}, ${c.booked} booked${when(t) ? ". " + when(t) : ""}</p>
${stops.length ? `<ol class="t-stops">${stops.map((s, i) => `<li>${i ? `<div class="t-leg">${esc(legText(t, i))}</div>` : ""}<button type="button" class="t-row" data-go="stop:${esc(s.id)}"><span class="t-num">${i + 1}</span><span><b>${esc(s.name)}</b><small>${esc(range(s.arrive, s.leave))}</small></span><small>${s.nights ? nights(s.nights) : "No night"}</small></button></li>`).join("")}</ol>` : `<p class="t-note" style="margin-top:var(--s4)">Add your first stop to see it on the map.</p>`}
${mapped ? "" : stops.length ? `<p class="t-note s">None of these stops has a place on the map yet. Open one to set it.</p>` : ""}
<div class="t-acts">${btn("Change the plan", "edit")}</div>
<div class="t-panels">${sort.length || !(endOf(t) < today()) ? `<section class="sr-panel" data-wash="sand"><div class="t-head"><h2>Still to sort</h2><span>${left ? left + " left" : "All done"}</span></div><ul class="t-list">${sort.map(todoRow).join("")}</ul><form class="t-addrow" data-form="todo"><input class="sr-input" name="t" maxlength="300" placeholder="Something to sort" aria-label="Something to sort" autocomplete="off"><button class="sr-btn sr-btn-secondary" type="submit">Add</button></form></section>` : ""}
${tasksPanel(t)}
<details class="sr-panel" data-wash="blue" id="all-passes" hidden><summary>Your passes<span></span></summary><div class="t-passes"></div></details>
${t.costs?.length ? `<details class="sr-panel"><summary>Costs</summary><dl class="t-facts two">${t.costs.map(([a, b]) => `<div><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join("")}</dl></details>` : ""}</div>${stateLine()}</div></main>`;
}
const todoRow = (x) => x.own ? `<li class="t-todo"${x.done ? " data-done" : ""}><button type="button" data-do="tick" data-id="${esc(x.id)}" aria-pressed="${!!x.done}" aria-label="Done: ${esc(x.text)}"></button><span><button type="button" class="t-words" data-do="todo" data-id="${esc(x.id)}">${esc(x.text)}</button>${x.link ? ` <a href="${esc(safeLink(x.link))}" target="_blank" rel="noopener">Open</a>` : ""}</span><span></span></li>`
  : `<li class="t-todo"><span class="t-dot" aria-hidden="true">!</span><button type="button" class="t-words" data-go="${esc(x.go)}">${esc(x.text)}${x.sub ? `<small>${esc(x.sub)}</small>` : ""}</button><span></span></li>`;

const passKey = (x) => (x.kind === "stay" ? "stay:" : isTravel(x) ? "travel:" : "plan:") + x.id;
const passRow = (k, label) => `<div class="t-passes" data-passes="${esc(k)}" data-label="${esc(label)}"></div>`;
const refs = (x) => (x.refs?.length || x.pin ? `<div class="t-refs">${(x.refs ?? []).map(([l, v]) => `<button type="button" class="t-ref" data-copy="${esc(v)}"><small>${esc(l)}</small>${esc(v)}</button>`).join("")}${x.pin ? `<button type="button" class="t-ref" data-pin="${esc(x.pin)}"><small>PIN</small>Show</button>` : ""}</div>` : "");
const factList = (rows) => { const r = rows.filter((f) => f[1]); return r.length ? `<dl class="t-facts">${r.map(([a, b]) => `<div><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join("")}</dl>` : ""; };
const more = (x, rows) => { const f = factList([...rows, ...(x.facts ?? [])]), l = (x.links ?? []).map(([a, b]) => out(a || "Open", b)).join(""); return f || x.notes || l ? `<details class="t-more"><summary>Details</summary>${f}${x.notes ? `<p class="t-note s">${esc(x.notes)}</p>` : ""}${l ? `<div class="t-acts">${l}</div>` : ""}</details>` : ""; };
const editX = (x) => `<button type="button" class="t-x" data-do="thing" data-id="${esc(x.id)}" aria-label="Change ${esc(x.title)}">${icon("edit")}</button>`;
const clashNote = (t, x) => { const c = clashes(t).find((k) => k.thing.id === x.id); return c ? `<p class="sr-notice" data-tone="warn" style="margin-top:var(--s3)"><b>Doesn’t match the plan.</b> It’s ${esc(c.why)}.</p>` : ""; };

function vStop(t) {
  const s = stopsOf(t).find((x) => x.id === sub);
  if (!s) return vPlan(t);
  const mine = t.things.filter((x) => x.stop === s.id), stays = mine.filter((x) => x.kind === "stay"), plans = mine.filter((x) => x.kind === "plan").sort((a, b) => (a.date ?? "9").localeCompare(b.date ?? "9") || (a.time ?? "99").localeCompare(b.time ?? "99")), way = mine.filter(isTravel);
  const row = (x, words) => `<li id="thing-${esc(x.id)}"><button type="button" class="t-thing" data-do="show" data-id="${esc(x.id)}"><span>${esc(x.title)}${words ? `<small>${esc(words)}</small>` : ""}</span>${status(x.status)}</button></li>`;
  const sec = (h, rows, empty) => `<section class="t-sec"><div class="t-head"><h2>${h}</h2></div>${rows.length ? `<ul class="t-list">${rows.join("")}</ul>` : `<p class="t-sub">${empty}</p>`}</section>`;
  return `<main class="t-page t-split"><div class="t-pic"><button type="button" class="t-b back" data-do="tab" data-v="plan" aria-label="Back to the plan">${icon("back")}</button><button type="button" class="t-b r" data-do="photo" data-key="photo:${esc(s.id)}" aria-label="Choose your photo of ${esc(s.name)}">${icon("camera")}</button><div class="t-pict" data-photo="photo:${esc(s.id)}" data-alt="Your photo of ${esc(s.name)}" data-map="${esc(t.id)}" data-only="${esc(s.id)}"></div></div>
<div class="t-in"><h1 class="t-place" tabindex="-1">${esc(s.name)}</h1><p class="t-sub">${esc(range(s.arrive, s.leave))}, ${s.nights ? nights(s.nights) : "no night"}</p>
${way.length ? sec("Getting here", way.map((x) => row(x, [x.date && day(x.date), x.time].filter(Boolean).join(", "))), "") : ""}
${s.nights && !s.noRoom ? sec("Staying", stays.map((x) => row(x, x.checkin ? `Check in ${x.checkin}` : x.date ? range(x.date, x.endDate ?? x.date) : "")), "Nowhere yet.") : stays.length ? sec("Staying", stays.map((x) => row(x, "")), "") : ""}
${sec("Doing", plans.map((x) => row(x, [x.date && day(x.date), x.time && (x.endTime ? `${x.time} to ${x.endTime}` : x.time)].filter(Boolean).join(", "))), "Nothing planned yet.")}
${s.notes ? `<section class="t-sec"><div class="t-head"><h2>Notes</h2></div><p class="t-note">${esc(s.notes)}</p></section>` : ""}
${passRow("place:" + s.id, s.name + " ticket")}
<div class="t-acts">${btn("Change this stop", "stop", "secondary", `data-id="${esc(s.id)}"`)}${s.map || placed(s) ? out("Map", mapsTo(s.map || `${s.lat},${s.lon}`)) : ""}${(s.contacts ?? []).map((c) => out(c[0] || c[2] || "Contact", c[1])).join("")}</div></div></main>`;
}

const goTo = (g) => { const [k, id] = g.split(":"), t = trip(); if (k === "stop") return go("stop", id); if (k === "room") return thingSheet({ kind: "stay", stop: id }); const x = t.things.find((y) => y.id === id); if (!x) return; if (x.kind === "plan") return showThing(id); go(x.kind === "stay" ? "stays" : "travel"); requestAnimationFrame(() => setTimeout(() => { const el = $("thing-" + id); el?.scrollIntoView({ block: "center" }); el?.classList.add("t-flash"); }, 60)); };
function dayRoute(d, nowAt) {
  return d.steps.length ? `<ol class="t-route">${d.steps.map((s) => `<li${nowAt && s.order < nowAt ? " data-past" : ""}${s.dot ? "" : " data-way"}><time>${esc(s.time)}</time><div>${s.go ? `<button type="button" class="t-words" data-go="${esc(s.go)}">${esc(s.text)}</button>` : esc(s.text)}${s.sub ? `<small>${esc(s.sub)}</small>` : ""}</div></li>`).join("")}</ol>` : `<p class="t-sub" style="margin-top:var(--s2)">Nothing planned.</p>`;
}
const night = (d) => (d.night ? `<p class="t-night">${icon("stay")}<button type="button" class="t-words" data-go="thing:${esc(d.night.id)}">${esc(d.night.title)}${d.night.breakfast ? ", breakfast included" : ""}</button></p>` : "");
function vDays(t) {
  const t0 = today(), all = daysOf(t), up = nextUp(t, t0, clock()), panel = (d) => `<section class="sr-panel t-day" id="day-${d.date}"><div class="t-head"><div><p class="t-eye">${esc(longDay(d.date))}</p><h2>${esc(d.title)}</h2></div></div>${dayRoute(d)}${night(d)}</section>`;
  if (!up) return `<main class="t-page t-days"><header class="t-top"><h1 tabindex="-1">Days</h1></header><div class="t-in"><div class="t-panels" style="margin-top:0">${all.map(panel).join("")}</div></div></main>`;
  const before = all.filter((d) => d.date < t0), after = all.filter((d) => d.date > t0);
  return `<main class="t-page t-days"><header class="t-top"><h1 tabindex="-1">Today</h1></header><div class="t-in"><section class="t-next"><p class="t-sub">${esc(longDay(t0))}${up.step ? ". Next up" : ""}</p>${up.step ? `<p class="big">${esc(up.step.time)}</p><p class="what">${esc(up.step.text)}</p>${up.step.sub ? `<p class="t-sub">${esc(up.step.sub)}</p>` : ""}` : `<p class="what" style="margin-top:var(--s2)">${esc(up.day.title)}</p>`}${dayRoute(up.day, clock())}${night(up.day)}</section>
${after.length ? `<div class="t-panels">${after.map(panel).join("")}</div>` : ""}${before.length ? `<div class="t-panels"><details class="sr-panel"><summary>Earlier days<span>${before.length}</span></summary><div class="t-panels" style="margin-top:var(--s3)">${before.map((d) => `<section class="t-day"><p class="t-eye">${esc(longDay(d.date))}</p><h2>${esc(d.title)}</h2>${dayRoute(d)}${night(d)}</section>`).join("")}</div></details></div>` : ""}</div></main>`;
}

function vTravel(t) {
  const list = t.things.filter(isTravel).sort((a, b) => (a.date ?? "9").localeCompare(b.date ?? "9") || (a.time ?? "99").localeCompare(b.time ?? "99"));
  return `<main class="t-page"><header class="t-top"><h1 tabindex="-1">Travel</h1>${btn("Add travel", "addkind", "secondary", 'data-kind="flight"')}</header><div class="t-in">${list.length ? `<div class="t-panels cols" style="margin-top:0">${list.map((x) => `<article class="sr-panel" data-wash="blue" id="thing-${esc(x.id)}"><div class="t-cardhead"><div><p class="t-eye">${esc([x.date && day(x.date), [x.carrier, x.number].filter(Boolean).join(" ")].filter(Boolean).join(", "))}</p><h3>${esc(x.title)}</h3></div>${editX(x)}</div>
<div class="t-times"><div><b>${esc(x.time || "–")}</b><small>${esc(x.from)}</small></div>${icon(x.kind)}<div><b>${esc(x.endTime || "–")}</b><small>${esc([x.endDate && x.endDate !== x.date ? day(x.endDate) : "", x.to].filter(Boolean).join(", "))}</small></div></div>
${x.seats ? `<p class="t-note s">Seats: ${esc(x.seats)}</p>` : ""}${x.vehicle ? `<p class="t-note s">${esc(x.vehicle)}</p>` : ""}${x.status === "booked" ? "" : `<p style="margin-top:var(--s2)">${status(x.status)}</p>`}${refs(x)}${clashNote(t, x)}${passRow(passKey(x), x.kind === "flight" ? `${x.number || x.title} boarding pass` : x.kind === "car" ? "Car hire voucher" : `${x.number || x.title} ticket`)}${more(x, [["Price", x.price]])}</article>`).join("")}</div>` : `<div class="sr-empty"><p class="sr-display">No travel yet</p><p>Flights, trains, sailings and hire cars will show here, with their times and references.</p></div>`}</div></main>`;
}
function vStays(t) {
  const list = t.things.filter((x) => x.kind === "stay").sort((a, b) => (a.date ?? "9").localeCompare(b.date ?? "9")), names = Object.fromEntries(t.stops.map((s) => [s.id, s.name])), t0 = today();
  const cancel = (x) => { if (!x.cancel || endOf(t) < t0) return ""; const n = daysBetween(t0, x.cancel); return `<p class="t-note s"${n >= 0 && n <= 7 ? ' style="color:var(--warn);font-weight:600"' : ""}>${n < 0 ? "Free cancellation has ended" : `${esc(x.cancelText || `Free to cancel until ${day(x.cancel)}`)}${n > 30 ? "" : n === 0 ? ". Last day" : n === 1 ? ". 1 day left" : `. ${n} days left`}`}</p>`; };
  return `<main class="t-page"><header class="t-top"><h1 tabindex="-1">Stays</h1>${btn("Add a stay", "addkind", "secondary", 'data-kind="stay"')}</header><div class="t-in">${list.length ? `<div class="t-panels cols" style="margin-top:0">${list.map((x) => `<article class="sr-panel" data-wash="violet" id="thing-${esc(x.id)}"><div class="t-cardhead"><div><p class="t-eye">${esc([names[x.stop], x.date && range(x.date, x.endDate ?? x.date), x.date && x.endDate && nights(daysBetween(x.date, x.endDate))].filter(Boolean).join(", "))}</p><h3>${esc(x.title)}</h3></div>${editX(x)}</div>
${x.room || x.breakfast ? `<p class="t-note s">${esc([x.room, x.breakfast ? "Breakfast included" : ""].filter(Boolean).join(". "))}</p>` : ""}${x.status === "booked" ? "" : `<p style="margin-top:var(--s2)">${status(x.status)}</p>`}${x.checkin || x.checkout ? `<div class="t-two"><div><small>Check in</small><b>${esc(x.checkin || "–")}</b></div><div><small>Check out</small><b>${esc(x.checkout || "–")}</b></div></div>` : ""}${refs(x)}${cancel(x)}${clashNote(t, x)}
<div class="t-acts">${out("Directions", mapsTo([x.title, x.address || names[x.stop]].filter(Boolean).join(", ")))}${x.phone ? out("Call", "tel:" + x.phone.replace(/[^\d+]/g, "")) : ""}</div>${passRow(passKey(x), x.title)}${more(x, [["Address", x.address], ["Phone", x.phone], ["Price", x.price], ["Payment", x.pay], ["Parking", x.parking]])}</article>`).join("")}</div>` : `<div class="sr-empty"><p class="sr-display">Nowhere to stay yet</p><p>Hotels and rooms will show here, with their references and directions.</p></div>`}</div></main>`;
}

// ---------- change the plan ----------
let openRow = null;
function vEdit(t) {
  draft ??= { start: t.start, stops: structuredClone(t.stops) };
  const d = { ...t, ...draft }, stops = stopsOf(d), n = stops.reduce((a, s) => a + s.nights, 0);
  const here = (i, words) => `<button type="button" class="t-addhere" data-do="stop-add" data-i="${i}"><i>+</i>${words}</button>`;
  return `<main class="t-page t-edit"><header class="t-top"><button type="button" class="t-b" data-do="edit-close" aria-label="Back without saving">${icon("back")}</button></header><div class="t-in"><h1 class="t-place" tabindex="-1">Change the plan</h1><p class="t-sub" aria-live="polite">${stops.length ? `${esc(range(d.start, endOf(d)))}, ${nights(n)} in all` : "No stops yet"}</p>
<div class="sr-field" style="margin-top:var(--s4)"><label for="e-start">Starts</label><input class="sr-input" type="date" id="e-start" value="${esc(d.start)}" required></div>
<ol class="t-stops">${stops.map((s, i) => `<li>${i ? here(i, "Add a stop here") : ""}<div class="t-row"><span class="t-num">${i + 1}</span><button type="button" data-do="row" data-id="${esc(s.id)}" aria-expanded="${openRow === s.id}"><b>${esc(s.name)}</b><small>${esc(range(s.arrive, s.leave))}</small></button><span class="t-step"><button type="button" data-do="fewer" data-id="${esc(s.id)}" aria-label="One night fewer in ${esc(s.name)}"${s.nights ? "" : " disabled"}>−</button><output aria-label="Nights in ${esc(s.name)}">${s.nights}</output><button type="button" data-do="extra" data-id="${esc(s.id)}" aria-label="One night more in ${esc(s.name)}">+</button></span></div>${openRow === s.id ? `<div class="t-stopacts">${btn("Move up", "up", "secondary", `data-id="${esc(s.id)}"${i ? "" : " disabled"}`)}${btn("Move down", "down", "secondary", `data-id="${esc(s.id)}"${i < stops.length - 1 ? "" : " disabled"}`)}${btn("Take out", "out", "danger", `data-id="${esc(s.id)}"`)}</div>` : ""}</li>`).join("")}</ol>
${here(stops.length, stops.length ? "Add a stop at the end" : "Add your first stop")}
<p class="t-sub" style="margin-top:var(--s4)">Tap a stop to move it or take it out. Later dates move with your nights, and you’re asked first if a booking would clash.</p>
<button type="button" class="sr-btn sr-btn-primary t-go" data-do="edit-save">Save the plan</button></div></main>`;
}
const changed = () => { const t = trip(); return !!draft && !!t && (draft.start !== t.start || JSON.stringify(draft.stops) !== JSON.stringify(t.stops)); };
async function savePlan(sure = false) {
  const t = trip();
  if (!changed()) return go("plan");
  if (!draft.start) return toast("Choose a start date first");
  const next = replan(t, draft), lost = t.things.filter((x) => !next.things.some((y) => y.id === x.id)), hit = newClashes(t, next);
  if (!sure && (hit.length || lost.length)) return openSheet(hit.length ? (hit.length === 1 ? "This clashes with a booking" : `This clashes with ${hit.length} bookings`) : "This takes things out", `
${hit.length ? `<ul class="t-clash">${hit.map((c) => `<li>${esc(c.thing.title)}<small>It’s ${esc(c.why)}.</small></li>`).join("")}</ul><p class="t-note s" style="margin-bottom:var(--s4)">If you go ahead, they keep the dates they’re booked for and go on your list to sort. Nothing is changed with the hotel or airline.</p>` : ""}
${lost.length ? `<p style="font-weight:600">Taken out with ${lost.length === 1 ? "its stop" : "their stop"}</p><ul class="t-clash">${lost.map((x) => `<li>${esc(x.title)}${x.status === "booked" ? "<small>Booked. This doesn’t cancel it.</small>" : ""}</li>`).join("")}</ul>` : ""}
<div class="t-foot">${btn("Save the plan anyway", "edit-sure", "primary")}${btn("Go back", "close", "secondary")}</div>`);
  try { await commit(next); } catch (e) { return toast(e.message); }
  draft = null; openRow = null; closeSheet(); go("plan"); toast("Plan saved", true);
}
const moveStop = (id, by) => { const i = draft.stops.findIndex((s) => s.id === id), j = i + by; if (i < 0 || j < 0 || j >= draft.stops.length) return; const [s] = draft.stops.splice(i, 1); draft.stops.splice(j, 0, s); draw(true); app.querySelector(`[data-do="${by < 0 ? "up" : "down"}"][data-id="${CSS.escape(id)}"]`)?.focus(); };

// ---------- sheets ----------
let backTo = null, onSheet = null;
function openSheet(title, html, { ready, submit } = {}) {
  if (sheet.hidden) backTo = document.activeElement;
  sheet.innerHTML = `<h2 id="sheet-title">${esc(title)}</h2><button type="button" class="t-b t-close" data-do="close" aria-label="Close">${icon("x")}</button>${html}`;
  $("toast").hidden = true; sheet.hidden = $("scrim").hidden = false; sheet.scrollTop = 0; document.body.style.overflow = "hidden"; onSheet = submit ?? null;
  ready?.(); fillPictures();
  if (!sheet.contains(document.activeElement) || document.activeElement === document.body) sheet.focus({ preventScroll: true });
}
function closeSheet() { if (sheet.hidden) return; sheet.hidden = $("scrim").hidden = true; sheet.innerHTML = ""; document.body.style.overflow = ""; onSheet = null; if (backTo?.isConnected) backTo.focus({ preventScroll: true }); backTo = null; }
let toastTimer = null;
function toast(words, withUndo = false) { $("toast").innerHTML = `<span>${esc(words)}</span>${withUndo ? '<button type="button" data-do="undo">Undo</button>' : ""}`; $("toast").hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => ($("toast").hidden = true), withUndo ? 9000 : 3500); }
const field = (name, label, value = "", { type = "text", help = "", attrs = "", list } = {}) => `<div class="sr-field"><label for="f-${name}">${esc(label)}</label>${type === "area" ? `<textarea class="sr-textarea" id="f-${name}" name="${name}" ${attrs}>${esc(value)}</textarea>` : type === "select" ? `<select class="sr-select" id="f-${name}" name="${name}" ${attrs}>${list.map(([v, l]) => `<option value="${esc(v)}"${v === (value ?? "") ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>` : `<input class="sr-input" type="${type}" id="f-${name}" name="${name}" value="${esc(value)}" autocomplete="off" ${attrs}>`}${help ? `<span class="sr-help">${esc(help)}</span>` : ""}</div>`;
const pairRow = (name, a = "", b = "", [pa, pb]) => `<div class="t-pair" data-pair="${name}"><input class="sr-input" value="${esc(a)}" placeholder="${esc(pa)}" aria-label="${esc(pa)}" autocomplete="off"><input class="sr-input" value="${esc(b)}" placeholder="${esc(pb)}" aria-label="${esc(pb)}" autocomplete="off"><button type="button" class="t-x" data-do="pair-out" aria-label="Take this out">${icon("x")}</button></div>`;
const PAIRS = { refs: ["References", ["Booking reference", "ABC123"], "Add a reference"], facts: ["Other details", ["Bags", "1 each, 15 kg"], "Add a detail"], links: ["Links", ["Manage booking", "https://"], "Add a link"] };
const pairs = (name, rows = []) => `<fieldset><legend>${PAIRS[name][0]}</legend>${rows.map((r) => pairRow(name, r[0], r[1], PAIRS[name][1])).join("")}<button type="button" class="sr-btn sr-btn-quiet t-small" style="padding:0" data-do="pair-add" data-name="${name}">${PAIRS[name][2]}</button></fieldset>`;
const readPairs = (f, name) => [...f.querySelectorAll(`[data-pair="${name}"]`)].map((r) => [...r.querySelectorAll("input")].map((i) => i.value.trim())).filter((p) => p[1]).map(([a, b]) => [a || (name === "links" ? "Open" : PAIRS[name][1][0]), b]);

/** Asks about anything that looks like a passport or card number. True when it's fine to save. */
const allowed = new Set();
function numbersOk(form, value, was = null) {
  const before = new Set(was ? banned(was, { maybe: true }).map((b) => b.text) : []), found = banned(value, { maybe: true }).filter((b) => b.kind !== "maybe" || (!before.has(b.text) && !allowed.has(b.text)));
  form.querySelector(".t-notice")?.remove();
  if (!found.length) return true;
  const sure = found.filter((b) => b.kind !== "maybe"), el = document.createElement("div");
  el.className = "sr-notice t-notice"; el.dataset.tone = sure.length ? "fail" : "warn"; el.setAttribute("role", "alert");
  el.innerHTML = sure.length ? `<b>${esc(sure[0].text)}</b> looks like a ${sure[0].kind} number. Trips never keeps those, so please take it out.` : `<b>Is ${esc(found[0].text)} a passport number?</b> If it is, please take it out. Trips never keeps those.<div class="t-acts">${btn("It’s something else, keep it", "allow", "secondary", `data-n="${esc(found[0].text)}"`)}</div>`;
  (form.querySelector(".t-foot") ?? form.lastElementChild).before(el); el.scrollIntoView({ block: "nearest" });
  return false;
}

// ---------- one thing: look at it, change it, add it ----------
function showThing(id) {
  const t = trip(), x = t.things.find((y) => y.id === id);
  if (!x) return;
  if (x.kind !== "plan") return goTo("thing:" + id);
  const s = t.stops.find((y) => y.id === x.stop);
  openSheet(x.title, `<p class="t-eye">${esc([s?.name, x.date && longDay(x.date), x.time && (x.endTime ? `${x.time} to ${x.endTime}` : x.time)].filter(Boolean).join(", "))}</p><p style="margin-top:var(--s1)">${status(x.status)}</p>${x.detail ? `<p class="t-note" style="margin-top:var(--s3)">${esc(x.detail)}</p>` : ""}${x.notes ? `<p class="t-note s">${esc(x.notes)}</p>` : ""}${refs(x)}${clashNote(t, x)}<div style="margin-top:var(--s3)">${factList([["Address", x.address], ["Phone", x.phone], ["Price", x.price], ...(x.facts ?? [])])}</div>${passRow(passKey(x), x.title + " ticket")}<div class="t-foot">${btn("Change", "thing", "primary", `data-id="${esc(x.id)}"`)}${x.address ? out("Directions", mapsTo(x.title + ", " + x.address)) : ""}${(x.links ?? []).map(([a, b]) => out(a || "Open", b)).join("")}</div>`);
}
const LABELS = { stay: ["Name", "Quay House"], flight: ["Name", "Jersey to Manchester"], train: ["Name", "Paddington to Penzance"], sailing: ["Name", "Jersey to Poole"], bus: ["Name", "Airport bus"], car: ["Name", "Hire car"], plan: ["What", "Dinner at the fish place"] };
/** The form for any thing. onSave(thing) replaces saving to the trip (used while checking what Claude read). */
function thingSheet(from, { onSave, title } = {}) {
  const t = trip(), old = from.id ? from : null, x = { status: from.kind === "plan" || !from.kind ? "open" : "booked", ...from }, k = x.kind ?? "plan", stops = stopsOf(t), at = stops.find((s) => s.id === x.stop), travel = isTravel({ kind: k });
  if (!old && at) { if (k === "stay") { x.date ??= at.arrive; x.endDate ??= at.nights ? at.leave : addDays(at.arrive, 1); } else x.date ??= at.arrive; }
  const stopList = [["", travel ? "Not tied to a stop" : "No stop"], ...stops.map((s) => [s.id, travel ? `To ${s.name}` : s.name]), ...(travel ? [["end", "The way home"]] : [])];
  const time = (n, l, v) => field(n, l, v, { type: "time" }), date = (n, l, v, a = "") => field(n, l, v, { type: "date", attrs: a });
  const main = k === "stay" ? `<div class="t-form2">${date("date", "Check in", x.date, "required")}${date("endDate", "Check out", x.endDate, "required")}${field("checkin", "Check-in time", x.checkin, { attrs: 'placeholder="from 15:00"' })}${field("checkout", "Check-out time", x.checkout, { attrs: 'placeholder="until 11:00"' })}</div>${field("address", "Address", x.address)}`
    : k === "plan" ? `${date("date", "Day", x.date)}<div class="t-form2">${time("time", "Starts", x.time)}${time("endTime", "Ends", x.endTime)}</div>${field("detail", "Details", x.detail, { type: "area" })}`
    : `<div class="t-form2">${field("from", k === "car" ? "Collect from" : "From", x.from)}${field("to", k === "car" ? "Return to" : "To", x.to)}${date("date", k === "car" ? "Collect" : "Leaves", x.date, "required")}${time("time", "Time", x.time)}${date("endDate", k === "car" ? "Return" : "Arrives, if later", x.endDate)}${time("endTime", k === "car" ? "Return time" : "Gets in", x.endTime)}${field("carrier", k === "car" ? "Company" : "Operator", x.carrier)}${field("number", k === "car" ? "Voucher number" : "Number", x.number, { attrs: 'placeholder="EZY730"' })}</div>`;
  const extra = k === "stay" ? `${field("room", "Room", x.room)}<label class="sr-check"><input type="checkbox" name="breakfast"${x.breakfast ? " checked" : ""}> Breakfast included</label>${field("phone", "Phone", x.phone, { type: "tel" })}<div class="t-form2">${field("price", "Price", x.price)}${field("pay", "Payment", x.pay, { attrs: 'placeholder="Pay at the hotel"' })}${date("cancel", "Free to cancel until", x.cancel)}${field("pin", "PIN", x.pin)}</div>${field("parking", "Parking", x.parking)}`
    : k === "plan" ? `${field("address", "Address", x.address)}<div class="t-form2">${field("phone", "Phone", x.phone, { type: "tel" })}${field("price", "Price", x.price)}</div>` : `${field("seats", "Seats", x.seats, { attrs: 'placeholder="8A Sam, 8B Alex"' })}${k === "car" ? field("vehicle", "Car", x.vehicle) : ""}${field("price", "Price", x.price)}`;
  openSheet(title ?? (old ? "Change " + KINDS[k].toLowerCase() : "Add " + { stay: "a stay", flight: "a flight", train: "a train", sailing: "a sailing", bus: "a bus", car: "a hire car", plan: "a plan" }[k]), `<form>${travel && !old ? field("kind", "Kind", k, { type: "select", list: TRAVEL.map((v) => [v, KINDS[v]]) }) : ""}${field("title", LABELS[k][0], x.title, { attrs: `required maxlength="160" placeholder="${esc(LABELS[k][1])}"` })}<div class="t-form2">${field("stop", "Stop", x.stop, { type: "select", list: stopList })}${field("status", "Is it booked?", x.status, { type: "select", list: (k === "plan" ? ["booked", "pending", "todo", "open", "try", "info"] : ["booked", "pending", "todo"]).map((v) => [v, STATUS[v] || "Just a note"]) })}</div>${main}${pairs("refs", x.refs)}<details class="t-more"${old && (x.notes || x.facts?.length) ? " open" : ""}><summary>More</summary><div style="padding-top:var(--s2)">${extra}${field("notes", "Notes", x.notes, { type: "area" })}${pairs("facts", x.facts)}${pairs("links", x.links)}</div></details>
<div class="t-foot"><button class="sr-btn sr-btn-primary" type="submit">${onSave ? "Done" : old ? "Save" : "Add to the trip"}</button>${old && !onSave ? btn("Delete", "thing-out", "danger", `data-id="${esc(x.id)}"`) : ""}</div></form>`, {
    submit: async (f) => {
      const v = Object.fromEntries(new FormData(f)), got = { ...from, ...v, id: old?.id ?? newId("thing"), kind: v.kind || k, refs: readPairs(f, "refs"), facts: readPairs(f, "facts"), links: readPairs(f, "links").map(([a, b]) => [a, /^[a-z]+:/i.test(b) ? b : "https://" + b]) };
      if (k === "stay") got.breakfast = f.breakfast.checked;
      if (got.endDate && got.date && got.endDate < got.date) return formError(f, "endDate", k === "stay" ? "Check-out has to be after check-in." : "This has to be on or after the first date.");
      if (k === "stay" && got.endDate === got.date) return formError(f, "endDate", "Check-out has to be after check-in.");
      if (got.stop === "") delete got.stop; if (got.cancel !== old?.cancel) delete got.cancelText;
      if (!numbersOk(f, got, old)) return;
      const clean = cleanThing(got);
      // Once he changes a thing told in a hand-written day, the day tells it itself too.
      if (old?.inDays && ["title", "date", "time", "endDate", "endTime"].some((n) => (old[n] ?? "") !== (clean[n] ?? ""))) delete clean.inDays;
      if (onSave) return onSave({ ...clean, place: from.place });
      const tt = trip();
      await commit({ ...tt, things: old ? tt.things.map((y) => (y.id === clean.id ? clean : y)) : [...tt.things, clean] }); closeSheet(); draw(true); toast(old ? "Saved" : `Added to ${tt.stops.find((s) => s.id === clean.stop)?.name ?? "the trip"}`, true);
    } });
}
function formError(f, name, words) { f.querySelectorAll(".sr-error").forEach((e) => e.remove()); const i = f.elements[name]; i.setAttribute("aria-invalid", "true"); i.insertAdjacentHTML("afterend", `<span class="sr-error" role="alert">${esc(words)}</span>`); i.focus(); }

// ---------- add by describing it, or from a photo ----------
const T_BOOK = "trips.describe"; // what was typed is kept if there's no signal
function addSheet() {
  const t = trip(), on = !!sync;
  openSheet("Add to the trip", `<form>${field("text", "Describe it", local.get(T_BOOK) ?? "", { type: "area", attrs: 'placeholder="Dinner at the fish place in Falmouth, Thursday at 7, table for 2" maxlength="8000"', help: "Or paste a confirmation. Claude reads it, and you check it before it’s saved." })}<div class="t-foot" style="margin-top:0"><button class="sr-btn sr-btn-primary" type="submit"${on ? "" : " disabled"}>Read it</button>${btn("Use a photo", "book-photo", "secondary")}</div></form>
<div class="t-sec"><div class="t-head"><h2>Or type it in yourself</h2></div><div class="t-kinds">${["stay", "plan", "flight", "train", "sailing", "car"].map((k) => `<button type="button" data-do="addkind" data-kind="${k}">${icon(k === "plan" ? "days" : k)}${KINDS[k]}</button>`).join("")}</div></div>`, {
    ready: () => sheet.querySelector("textarea").addEventListener("input", (e) => local.set(T_BOOK, e.target.value)),
    submit: async (f) => { const text = f.text.value.trim(); if (text.length < 3) return formError(f, "text", "Say what it is first."); if (!numbersOk(f, { text })) return; await readBooking(f, { text }); } });
}
async function readBooking(form, src) {
  const t = trip(), b = form.querySelector("[type=submit]");
  form.querySelector(".t-notice")?.remove(); b.setAttribute("aria-busy", "true"); b.disabled = true;
  try {
    const got = await api("POST", "/read", { ...src, trip: { start: t.start, end: endOf(t), stops: stopsOf(t).map((s) => ({ name: s.name, arrive: s.arrive, leave: s.leave })) } });
    if (trip()?.id !== t.id || !form.isConnected) return;
    if (!got.things.length) throw new Error(got.note || "I couldn’t find anything to add in that.");
    checkSheet(got.things.map((x) => { const { place, ...y } = x; return { ...y, id: newId("thing"), stop: guessStop(t, y, place), place }; }), got);
  } catch (e) {
    if (!form.isConnected) return;
    b.removeAttribute("aria-busy"); b.disabled = false;
    const words = e.status === 0 ? "No signal, so it can’t be read just now. You can type it in yourself, or try again later." : e.message[0].toUpperCase() + e.message.slice(1);
    b.parentElement.insertAdjacentHTML("beforebegin", `<div class="sr-notice t-notice" data-tone="fail" role="alert">${esc(words)}</div>`);
  }
}
/** What Claude read, to check. Nothing is saved until "Add". */
function checkSheet(things, got) {
  const t = trip(), names = { ...Object.fromEntries(t.stops.map((s) => [s.id, s.name])), end: "The way home" };
  const line = (x) => [x.date && (x.endDate && x.endDate !== x.date ? range(x.date, x.endDate) : day(x.date)), x.kind === "stay" ? x.checkin : x.time && (x.endTime ? `${x.time} to ${x.endTime}` : x.time)].filter(Boolean).join(", ");
  openSheet("Goes here", `<form>${got.left_out ? `<div class="sr-notice t-notice" data-tone="warn"><b>A passport or card number was left out.</b> Trips never keeps those.</div>` : ""}${things.map((x, i) => `<section class="t-sec"${i ? "" : ' style="margin-top:0"'}><div class="t-head"><h2>${esc(x.title)}</h2>${btn("Change", "check-edit", "quiet", `data-i="${i}" aria-label="Change ${esc(x.title)}"`)}</div>${factList([["Kind", KINDS[x.kind]], ["Stop", names[x.stop] ?? "Not matched to a stop"], ["When", line(x) || "No date given"], ["Status", STATUS[x.status]], ["Operator", [x.carrier, x.number].filter(Boolean).join(" ")], ["From", x.from], ["To", x.to], ...(x.refs ?? []), ["Room", x.room], ["Seats", x.seats], ["Address", x.address], ["Phone", x.phone], ["Price", x.price], ["Check out", x.checkout], ["Notes", x.notes]])}${things.length > 1 ? btn("Leave this one out", "check-out", "quiet", `data-i="${i}" style="padding:0"`) : ""}</section>`).join("")}${got.note ? `<p class="t-note s">${esc(got.note)}</p>` : ""}<div class="t-foot"><button class="sr-btn sr-btn-primary" type="submit">${things.length === 1 ? "Add to the trip" : `Add all ${things.length} to the trip`}</button></div></form>`, {
    ready: () => { checking = { things, got }; },
    submit: async (f) => { if (!numbersOk(f, things)) return; const tt = trip(); await commit({ ...tt, things: [...tt.things, ...things.map(({ place, ...x }) => x)] }); local.del(T_BOOK); closeSheet(); draw(true); toast(things.length === 1 ? "Added to the trip" : `${things.length} added to the trip`, true); } });
}
let checking = null;

/** A photo of a booking: cover or crop what shouldn't be sent, then read it. The original never leaves the phone. */
async function photoSheet(file) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { return toast("That picture can’t be opened. Try a JPEG, PNG or a screenshot."); }
  let mode = "cover", drag = null; const done = [], view = () => done.filter((o) => o.crop).pop()?.crop ?? { x: 0, y: 0, w: bmp.width, h: bmp.height };
  openSheet("Before it’s read", `<form><p style="margin-bottom:var(--s3)">Drag over anything private to cover it, such as a passport or card number. Only what you see here goes to Claude, and the photo isn’t kept.</p><div class="sr-seg" role="group" aria-label="Dragging will" style="margin-bottom:var(--s3)"><button type="button" data-mode="cover" aria-pressed="true">Cover</button><button type="button" data-mode="crop" aria-pressed="false">Crop</button></div><canvas class="t-canvas" role="img" aria-label="Your photo of the booking"></canvas><div class="t-foot"><button class="sr-btn sr-btn-primary" type="submit">Read this photo</button>${btn("Undo", "photo-undo", "secondary", "disabled")}</div></form>`, {
    submit: async (f) => { const c = paint(document.createElement("canvas")), data = c.toDataURL("image/jpeg", 0.85); await readBooking(f, { image: data, media_type: "image/jpeg" }); } });
  const canvas = sheet.querySelector("canvas");
  function paint(c, extra) {
    const v = view(), k = Math.min(1, 1600 / Math.max(v.w, v.h)); c.width = Math.max(1, Math.round(v.w * k)); c.height = Math.max(1, Math.round(v.h * k));
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, v.x, v.y, v.w, v.h, 0, 0, c.width, c.height);
    g.fillStyle = "#000"; for (const r of [...done.filter((o) => o.cover).map((o) => o.cover), ...(extra?.cover ? [extra.cover] : [])]) g.fillRect((r.x - v.x) * k, (r.y - v.y) * k, r.w * k, r.h * k);
    if (extra?.crop) { g.strokeStyle = "#0e6b6a"; g.lineWidth = Math.max(3, c.width / 150); g.strokeRect((extra.crop.x - v.x) * k, (extra.crop.y - v.y) * k, extra.crop.w * k, extra.crop.h * k); }
    return c;
  }
  const show = (x) => { paint(canvas, x); sheet.querySelector('[data-do="photo-undo"]').disabled = !done.length; }, at = (e) => { const r = canvas.getBoundingClientRect(), v = view(); return { x: v.x + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * v.w, y: v.y + Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) * v.h }; }, box = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });
  canvas.addEventListener("pointerdown", (e) => { canvas.setPointerCapture(e.pointerId); drag = at(e); });
  canvas.addEventListener("pointermove", (e) => { if (drag) show({ [mode]: box(drag, at(e)) }); });
  canvas.addEventListener("pointerup", (e) => { if (!drag) return; const r = box(drag, at(e)), v = view(); drag = null; if (r.w > v.w * 0.02 && r.h > v.h * (mode === "crop" ? 0.02 : 0.004)) done.push({ [mode]: r }); show(); });
  canvas.addEventListener("pointercancel", () => { drag = null; show(); });
  sheet.querySelector(".sr-seg").addEventListener("click", (e) => { const b = e.target.closest("[data-mode]"); if (!b) return; mode = b.dataset.mode; for (const x of sheet.querySelectorAll("[data-mode]")) x.setAttribute("aria-pressed", String(x === b)); });
  sheet.querySelector('[data-do="photo-undo"]').addEventListener("click", () => { done.pop(); show(); });
  show();
}

// ---------- stops, new trips, trip details ----------
/** A place search inside a sheet. pick({name, lat?, lon?}) when one is chosen. */
function placeSearch(label, value, pick) {
  const html = `${field("place", label, value, { attrs: 'placeholder="St Ives" maxlength="80" role="combobox" aria-expanded="false" aria-controls="hits"' })}<ul class="t-hits" id="hits"></ul>`;
  const ready = () => {
    const input = sheet.querySelector("#f-place"), hits = sheet.querySelector("#hits"), near = (trip()?.stops ?? []).filter(placed); let found = [], n = 0, wait = null;
    const list = (q) => { hits.innerHTML = found.map((p, i) => `<li><button type="button" data-hit="${i}">${esc(p.name)}<small>${esc(p.where)}</small></button></li>`).join("") + (q.length > 1 ? `<li><button type="button" data-hit="own">Use “${esc(q)}” as it is<small>It won’t show on the map</small></button></li>` : ""); input.setAttribute("aria-expanded", String(!!hits.innerHTML)); };
    const look = async () => {
      const q = input.value.trim(), mine = ++n; clearTimeout(wait);
      found = q.length > 1 ? await findPlaces(q, { near }).catch(() => []) : [];
      if (mine !== n || !input.isConnected) return; list(q);
      if (q.length > 2 && found.length < 3 && navigator.onLine && !setup.noRoads) wait = setTimeout(async () => { const extra = await findOnline(q).catch(() => []); if (mine !== n || !input.isConnected) return; found = [...found, ...extra.filter((e) => !found.some((p) => miles(p, e) < 3))].slice(0, 8); list(q); }, 600);
    };
    input.addEventListener("input", look); input.focus();
    hits.addEventListener("click", (e) => { const b = e.target.closest("[data-hit]"); if (!b) return; const p = b.dataset.hit === "own" ? { name: input.value.trim() } : found[+b.dataset.hit]; n++; clearTimeout(wait); hits.innerHTML = ""; input.value = p.name; input.setAttribute("aria-expanded", "false"); pick(p); });
  };
  return { html, ready };
}
function addStopSheet(i) {
  const s = placeSearch("Where?", "", (p) => { draft.stops.splice(i, 0, { id: newId("stop"), name: p.name, nights: draft.stops.length ? 1 : 2, ...(placed(p) ? { lat: p.lat, lon: p.lon } : {}) }); closeSheet(); draw(true); });
  openSheet("Add a stop", s.html, { ready: s.ready, submit: null });
}
function newTrip() {
  let at = null; const s = placeSearch("First stop", "", (p) => { at = p; });
  openSheet("New trip", `<form>${field("name", "Name", "", { attrs: 'required maxlength="80" placeholder="Cornwall in May"' })}<div class="t-form2">${field("start", "Starts", "", { type: "date", attrs: "required" })}${field("nights", "Nights at the first stop", "2", { type: "number", attrs: 'min="0" max="365" inputmode="numeric"' })}</div>${s.html}<div class="t-foot"><button class="sr-btn sr-btn-primary" type="submit">Start the trip</button></div></form>`, {
    ready: () => { s.ready(); sheet.querySelector("#f-name").focus(); sheet.querySelector("#f-place").removeAttribute("aria-expanded"); },
    submit: async (f) => {
      const name = f.elements.name.value.trim(), typed = f.place.value.trim();
      if (!name) return formError(f, "name", "Give it a name."); if (!f.start.value) return formError(f, "start", "Choose a start date.");
      if (!numbersOk(f, { name, typed })) return;
      const p = at && at.name === typed ? at : typed ? { name: typed } : null, id = newId(name.toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "trip");
      await commit({ id, name, start: f.start.value, stops: p ? [{ id: newId("stop"), name: p.name, nights: Math.max(0, Math.round(+f.nights.value || 0)), ...(placed(p) ? { lat: p.lat, lon: p.lon } : {}) }] : [], things: [], todo: [] });
      closeSheet(); go("edit", null, id); toast("Trip started. Add the rest of your stops here.");
    } });
}
function stopSheet(id) {
  const t = trip(), s = t.stops.find((x) => x.id === id), i = t.stops.indexOf(s); let at = null;
  const p = placeSearch("Name", s.name, (x) => { at = x; });
  openSheet("Change " + s.name, `<form>${p.html}<p class="t-sub" style="margin:0 0 var(--s4)">${placed(s) ? "Search again to move it on the map." : "Pick a place from the search to put it on the map."}</p>${field("notes", "Notes", s.notes, { type: "area" })}${i ? `<div class="t-form2">${field("mode", "Getting here", s.leg?.mode ?? "drive", { type: "select", list: MODES.map((m) => [m, modeName(m)]) })}${field("mins", "Minutes", s.leg?.by === "own" ? s.leg.mins : "", { type: "number", attrs: 'min="0" max="20000" inputmode="numeric" placeholder="Worked out"' })}</div>` : ""}<label class="sr-check"><input type="checkbox" name="noRoom"${s.noRoom ? " checked" : ""}> No room needed here</label>${field("map", "Address for the Map button", s.map)}${contactRows(s.contacts)}<div class="t-foot"><button class="sr-btn sr-btn-primary" type="submit">Save</button></div></form>`, {
    ready: () => { p.ready(); sheet.focus({ preventScroll: true }); },
    submit: async (f) => {
      const name = f.place.value.trim(); if (!name) return formError(f, "place", "It needs a name.");
      const n = { ...s, name, notes: f.notes.value.trim(), noRoom: f.noRoom.checked, map: f.map.value.trim(), contacts: [...f.querySelectorAll('[data-pair="contacts"]')].map((r) => [...r.querySelectorAll("input")].map((x) => x.value.trim())).filter((c) => c[1]).map(([a, b]) => [a || b, contactLink(b), b]) };
      if (at && at.name === name && placed(at)) { n.lat = at.lat; n.lon = at.lon; }
      if (i) { const mins = Math.round(+f.mins.value || 0), mode = f.mode.value; if (mins) n.leg = { ...(s.leg?.by === "own" ? s.leg : {}), mode, mins, by: "own" }; else if (mode !== (s.leg?.mode ?? "drive") || s.leg?.by === "own") n.leg = { mode }; }
      if (!numbersOk(f, n, s)) return;
      const tt = trip(); await commit({ ...tt, stops: tt.stops.map((x) => (x.id === id ? n : x)) }); closeSheet(); draw(true); toast("Saved", true);
    } });
}
const contactLink = (v) => (/^(https?|tel|mailto):/i.test(v) ? v : v.includes("@") ? "mailto:" + v : /^[+\d][\d\s()-]{5,}$/.test(v) ? "tel:" + v.replace(/[^\d+]/g, "") : "https://" + v);
PAIRS.contacts = ["Contacts", ["Front desk", "Phone, email or web address"], "Add a contact"];
const contactRows = (c = []) => pairs("contacts", c.map((x) => [x[0], x[2] || x[1].replace(/^(tel|mailto):/i, "")]));
function detailsSheet() {
  const t = trip();
  openSheet("Trip details", `<form>${field("name", "Name", t.name, { attrs: 'required maxlength="80"' })}${field("people", "Who’s going", (t.people ?? []).join(", "), { help: "Names with commas between. Used to label passes." })}<div class="t-foot"><button class="sr-btn sr-btn-primary" type="submit">Save</button>${btn(passes.some((p) => p.key === "cover") ? "Change the photo" : "Add a photo", "photo", "secondary", 'data-key="cover"')}${btn("Delete the trip", "trip-out", "danger")}</div></form>`, {
    submit: async (f) => { const v = { name: f.elements.name.value.trim(), people: f.people.value.split(",").map((s) => s.trim()).filter(Boolean) }; if (!v.name) return formError(f, "name", "It needs a name."); if (!numbersOk(f, v)) return; await commit({ ...trip(), ...v }); closeSheet(); draw(true); toast("Saved", true); } });
}
function todoSheet(id) {
  const x = trip().todo.find((y) => y.id === id);
  openSheet("Change this", `<form>${field("text", "What needs sorting", x.text, { type: "area", attrs: "required" })}${field("link", "Link", x.link, { attrs: 'inputmode="url"' })}<div class="t-foot"><button class="sr-btn sr-btn-primary" type="submit">Save</button>${btn("Delete", "todo-out", "danger", `data-id="${esc(id)}"`)}</div></form>`, {
    submit: async (f) => { const n = { ...x, text: f.text.value.trim(), link: f.link.value.trim() }; if (!n.text) return formError(f, "text", "Say what it is."); if (n.link && !/^[a-z]+:/i.test(n.link)) n.link = "https://" + n.link; if (!numbersOk(f, n, x)) return; const t = trip(); await commit({ ...t, todo: t.todo.map((y) => (y.id === id ? n : y)) }); closeSheet(); draw(true); toast("Saved", true); } });
}

// ---------- maps, photos and passes ----------
const seen = new ResizeObserver(() => { clearTimeout(seen.t); seen.t = setTimeout(drawMaps, 120); });
function drawMaps() {
  seen.disconnect();
  for (const el of document.querySelectorAll("[data-map]")) {
    seen.observe(el);
    if (el.querySelector("img")) continue;
    const t = trips.find((x) => x.id === el.dataset.map), stops = t ? onMap(t).filter((s) => !el.dataset.only || s.id === el.dataset.only) : [], w = Math.round(el.clientWidth), h = Math.round(el.clientHeight);
    if (!w || !h) continue;
    const plain = !!el.dataset.plain, wide = innerWidth >= 1000, online = navigator.onLine && !setup.noTiles && !plain, key = [w, h, online, !!coast, JSON.stringify(stops.map((s) => [s.id, s.name, s.lat, s.lon, s.leg?.mode, s.leg?.from]))].join();
    if (el.dataset.drawn === key) continue;
    el.dataset.drawn = key;
    if (!stops.length) { el.innerHTML = ""; if (!plain && !el.dataset.photo) continue; continue; }
    el.innerHTML = mapSvg(stops, w, h, { rings: coast ?? [], online, label: `Map of ${t.name}`, pad: plain ? { t: 24, r: 90, b: 24, l: 40 } : wide ? { t: 90, r: 110, b: 90, l: 150 } : { t: 96, r: 70, b: 96, l: 56 } });
    el.parentElement.querySelector(".t-credit")?.remove();
    const g = el.querySelector(".t-tiles");
    if (g) { let left = g.children.length; for (const i of g.children) { i.addEventListener("load", () => { if (!--left) { g.classList.add("on"); el.insertAdjacentHTML("afterend", '<a class="t-credit" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap</a>'); } }); i.addEventListener("error", () => g.remove(), { once: true }); } }
  }
}
const urls = new Map(), urlOf = (p) => { if (!urls.has(p.id)) urls.set(p.id, URL.createObjectURL(p.blob)); return urls.get(p.id); }, forget = (id) => { if (urls.has(id)) { URL.revokeObjectURL(urls.get(id)); urls.delete(id); } };
async function loadPasses() { const id = cur; let got = []; try { got = (await passDb.forTrip(id)) ?? []; } catch {} if (cur !== id) return; passes = got.sort((a, b) => a.added - b.added); fillPictures(); }
const thumb = (p, short) => { const cap = short ? p.label.split(" · ").pop() : p.label; return `<button type="button" class="t-pass" data-pass="${p.id}" aria-label="Open ${esc(p.label)}"><img src="${urlOf(p)}" alt=""><span>${esc(cap)}</span></button>`; };
function fillPictures() {
  for (const el of document.querySelectorAll("[data-passes]")) { const mine = passes.filter((p) => p.key === el.dataset.passes); el.innerHTML = mine.map((p) => thumb(p, true)).join("") + `<button type="button" class="sr-btn sr-btn-quiet t-small" style="padding:0" data-do="pass" data-key="${esc(el.dataset.passes)}" data-label="${esc(el.dataset.label)}">${mine.length ? "Add another" : "Add a pass or QR code"}</button>`; }
  const box = $("all-passes"), mine = passes.filter((p) => !isPhoto(p));
  if (box) { box.hidden = !mine.length; box.querySelector("summary span").textContent = mine.length; box.querySelector(".t-passes").innerHTML = mine.map((p) => thumb(p)).join(""); }
  for (const el of document.querySelectorAll("[data-photo]")) { const p = passes.filter((x) => x.key === el.dataset.photo).pop(); if (p) { el.dataset.kind = "photo"; el.dataset.drawn = ""; el.innerHTML = `<img src="${urlOf(p)}" alt="${esc(el.dataset.alt)}">`; el.parentElement.querySelector(".t-credit")?.remove(); } }
  for (const el of document.querySelectorAll("[data-cover]:not([data-asked])")) { el.dataset.asked = "1"; passDb.forTrip(el.dataset.cover).then((l) => { const p = (l ?? []).filter((x) => x.key === "cover").pop(); if (p && el.isConnected) el.innerHTML = `<img src="${urlOf(p)}" alt="">`; }).catch(() => {}); }
}
let filing = null;
$("file-pass").addEventListener("change", async (e) => {
  const files = [...e.target.files], to = filing, t = trip(); e.target.value = ""; if (!files.length || !to || !t) return;
  const had = passes.filter((p) => p.key === to.key).length, people = t.people ?? [], many = had + files.length > 1 || people.length > 1;
  const names = files.map((_, i) => (many ? `${to.label} · ${people[had + i]?.split(" ")[0] ?? had + i + 1}` : to.label));
  openSheet(files.length === 1 ? "Save this pass" : `Save ${files.length} passes`, `<form>${names.map((n, i) => field("n" + i, files.length === 1 ? "Name" : `Name of pass ${i + 1}`, n, { attrs: "required" })).join("")}<p class="t-sub">Passes stay on this device. They’re never sent anywhere.</p><div class="t-foot"><button class="sr-btn sr-btn-primary" type="submit">Save</button></div></form>`, {
    submit: async (f) => { let n = 0; for (const [i, file] of files.entries()) { const r = { trip: t.id, key: to.key, label: f.elements["n" + i].value.trim() || names[i], blob: await shrink(file), added: Date.now() + i }; try { r.id = await passDb.add(r); passes.push(r); n++; } catch {} } navigator.storage?.persist?.().catch(() => {}); closeSheet(); fillPictures(); toast(n === files.length ? (n === 1 ? "Pass saved on this device" : `${n} passes saved on this device`) : "Couldn’t save that on this device"); } });
});
$("file-place").addEventListener("change", async (e) => {
  const file = e.target.files[0], key = filing?.key, t = trip(); e.target.value = ""; if (!file || !key || !t) return;
  const r = { trip: t.id, key, label: "Photo of the place", blob: await shrink(file, { max: 1600, over: 4e5, quality: 0.85 }), added: Date.now() };
  try { r.id = await passDb.add(r); for (const p of passes.filter((x) => x.key === key)) { await passDb.del(p.id).catch(() => {}); forget(p.id); } passes = [...passes.filter((x) => x.key !== key), r]; closeSheet(); draw(true); toast("Photo saved on this device"); } catch { toast("Couldn’t save that on this device"); }
});
$("file-book").addEventListener("change", (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) photoSheet(f); });

let showing = [], at = 0, wake = null, sure = false;
function openPass(id) { const p = passes.find((x) => x.id === id); if (!p) return; backTo ??= document.activeElement; showing = passes.filter((x) => x.key === p.key); if (showing.length < 2) showing = passes.filter((x) => !isPhoto(x)); at = Math.max(0, showing.indexOf(p)); sure = false; drawPass(); $("viewer").hidden = false; $("viewer").querySelector("button").focus(); navigator.wakeLock?.request("screen").then((w) => (wake = w)).catch(() => {}); }
function drawPass() { const p = showing[at], n = showing.length; $("viewer").innerHTML = `<div class="bar"><button type="button" data-do="pass-close">Done</button><b>${esc(p.label)}</b><button type="button" class="del" data-do="pass-out">${sure ? "Really delete?" : "Delete"}</button></div><div class="pic"><img src="${urlOf(p)}" alt="${esc(p.label)}"></div><div class="bar"><button type="button" data-do="pass-prev" aria-label="Previous pass"${at ? "" : " disabled"}>${icon("back")}</button><span>${n > 1 ? `${at + 1} of ${n}` : "Turn your brightness up for scanners"}</span><button type="button" data-do="pass-next" aria-label="Next pass"${at < n - 1 ? "" : " disabled"}><svg class="t-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></button></div>`; }
function closePass() { $("viewer").hidden = true; wake?.release().catch(() => {}); wake = null; if (backTo?.isConnected && sheet.hidden) { backTo.focus({ preventScroll: true }); backTo = null; } }

// ---------- Open Brain tasks for this trip: those whose project is the trip's name, on devices with the Open Brain key ----------
const OB = "openbrain.accessKey", OB_URL = "https://uftlxeahciewiitclkbu.supabase.co/functions/v1/open-brain-mcp";
async function obCall(name, args) {
  const r = await fetch(OB_URL, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "x-brain-key": local.get(OB) }, body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method: "tools/call", params: { name, arguments: args } }) });
  const raw = await r.text(), line = raw.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).reverse().find((l) => l.startsWith("{")), p = JSON.parse(line ?? raw), text = p.result?.content?.find((b) => b.type === "text")?.text ?? "";
  if (!r.ok || p.error || p.result?.isError) throw new Error(p.error?.message || text || "HTTP " + r.status); // a wrong key is HTTP 200 with an error inside
  return text;
}
async function loadTasks() {
  const t = trip(); ob = null; if (!t || !local.get(OB) || !navigator.onLine) return;
  try {
    const all = JSON.parse(await obCall("list_tasks", { format: "json", limit: 200, include_deferred: true, status: ["inbox", "next", "waiting", "done"] })), mine = [t.name, t.id].map((s) => s.trim().toLowerCase());
    if (cur !== t.id) return;
    ob = { id: t.id, list: (Array.isArray(all) ? all : []).filter((x) => mine.includes(String(x.project ?? "").trim().toLowerCase())).map((x) => ({ id: x.id, title: x.title, done: x.status === "done", due: x.due_date })).sort((a, b) => a.done - b.done || String(a.due ?? "9").localeCompare(String(b.due ?? "9"))) };
  } catch { if (cur === t.id) ob = { id: t.id, list: [], error: true }; }
  if (view === "plan" && sheet.hidden && !app.contains(document.activeElement?.closest?.("form"))) draw(true);
}
function tasksPanel(t) {
  if (ob?.id !== t.id) return "";
  return `<section class="sr-panel" data-wash="teal"><div class="t-head"><h2>Open Brain tasks</h2></div>${ob.error ? `<p class="t-sub">They couldn’t be read just now.</p>` : `<ul class="t-list">${ob.list.slice(0, 30).map((x) => `<li class="t-todo"${x.done ? " data-done" : ""}><button type="button" data-do="task" data-id="${esc(x.id)}" aria-pressed="${x.done}" aria-label="Done: ${esc(x.title)}"></button><span class="t-words">${esc(x.title)}${x.due && !x.done && /^\d{4}-\d\d-\d\d/.test(x.due) ? `<small>${esc(day(x.due.slice(0, 10)))}</small>` : ""}</span><span></span></li>`).join("")}</ul><form class="t-addrow" data-form="task"><input class="sr-input" name="t" maxlength="200" placeholder="A task for Open Brain" aria-label="A task for Open Brain" autocomplete="off"><button class="sr-btn sr-btn-secondary" type="submit">Add</button></form>`}</section>`;
}

// ---------- taps ----------
const acts = {
  trips: () => go("trips"), open: (b) => go("plan", null, b.dataset.id), tab: (b) => leave(() => go(b.dataset.v)), new: newTrip, details: detailsSheet, add: addSheet, close: closeSheet, undo: () => { $("toast").hidden = true; return undoLast(); },
  edit: () => { openRow = null; go("edit"); }, "edit-close": () => leave(() => go("plan")), "edit-drop": () => { draft = null; closeSheet(); (leaving ?? (() => go("plan")))(); }, "edit-save": () => savePlan(), "edit-sure": () => savePlan(true),
  row: (b) => { openRow = openRow === b.dataset.id ? null : b.dataset.id; draw(true); app.querySelector(`[data-do="row"][data-id="${CSS.escape(b.dataset.id)}"]`)?.focus(); },
  fewer: (b) => step(b, -1), extra: (b) => step(b, 1), up: (b) => moveStop(b.dataset.id, -1), down: (b) => moveStop(b.dataset.id, 1), out: (b) => { draft.stops = draft.stops.filter((s) => s.id !== b.dataset.id); openRow = null; draw(true); }, "stop-add": (b) => addStopSheet(+b.dataset.i),
  stop: (b) => stopSheet(b.dataset.id), show: (b) => showThing(b.dataset.id), thing: (b) => thingSheet(trip().things.find((x) => x.id === b.dataset.id)), addkind: (b) => thingSheet({ kind: b.dataset.kind, stop: view === "stop" ? sub : b.dataset.kind === "stay" ? undefined : undefined }),
  "thing-out": async (b) => { const t = trip(); await commit({ ...t, things: t.things.filter((x) => x.id !== b.dataset.id) }); closeSheet(); draw(true); toast("Deleted", true); },
  "pair-add": (b) => { b.insertAdjacentHTML("beforebegin", pairRow(b.dataset.name, "", "", PAIRS[b.dataset.name][1])); b.previousElementSibling.querySelector("input").focus(); }, "pair-out": (b) => b.closest(".t-pair").remove(),
  allow: (b) => { allowed.add(b.dataset.n); b.closest("form").requestSubmit(); }, "book-photo": () => $("file-book").click(),
  "check-edit": (b) => { const { things, got } = checking, i = +b.dataset.i; thingSheet(things[i], { title: "Change what was read", onSave: (x) => checkSheet(things.map((y, n) => (n === i ? x : y)), got) }); }, "check-out": (b) => checkSheet(checking.things.filter((_, i) => i !== +b.dataset.i), checking.got),
  tick: async (b) => { const t = trip(); await commit({ ...t, todo: t.todo.map((x) => (x.id === b.dataset.id ? { ...x, done: !x.done } : x)) }, "", { undoable: false }); draw(true); app.querySelector(`[data-do="tick"][data-id="${CSS.escape(b.dataset.id)}"]`)?.focus(); }, todo: (b) => todoSheet(b.dataset.id), "todo-out": async (b) => { const t = trip(); await commit({ ...t, todo: t.todo.filter((x) => x.id !== b.dataset.id) }); closeSheet(); draw(true); toast("Deleted", true); },
  task: async (b) => { const x = ob.list.find((y) => y.id === b.dataset.id); b.disabled = true; try { await (x.done ? obCall("update_task", { id: x.id, status: "next" }) : obCall("complete_task", { id: x.id })); await loadTasks(); } catch { b.disabled = false; toast("Couldn’t change that in Open Brain"); } },
  "trip-out": () => { const t = trip(), n = t.things.filter((x) => x.status === "booked").length; openSheet(`Delete ${t.name}?`, `<p>${n ? `It holds ${n} booking${n === 1 ? "" : "s"}. Deleting it doesn’t cancel anything. ` : ""}It goes from every device. You can undo it until you close the app.</p><div class="t-foot">${btn("Delete the trip", "trip-gone", "danger")}${btn("Keep it", "close", "secondary")}</div>`); },
  "trip-gone": async () => { const t = trip(); undo.push({ id: t.id, before: t, after: null }); await store_(t.id, null); closeSheet(); go("trips"); toast("Trip deleted", true); },
  photo: (b) => { filing = { key: b.dataset.key }; $("file-place").click(); }, pass: (b) => { filing = { key: b.dataset.key, label: b.dataset.label }; $("file-pass").click(); },
  "pass-close": closePass, "pass-prev": () => { at--; sure = false; drawPass(); }, "pass-next": () => { at++; sure = false; drawPass(); }, "pass-out": async () => { if (!sure) { sure = true; return drawPass(); } const p = showing[at]; await passDb.del(p.id).catch(() => {}); passes = passes.filter((x) => x.id !== p.id); closePass(); forget(p.id); fillPictures(); toast("Deleted from this device"); },
  "show-key": (b) => { const i = $("f-key"), on = i.type === "password"; i.type = on ? "text" : "password"; b.textContent = on ? "Hide it" : "Show what I’ve entered"; b.setAttribute("aria-pressed", on); },
  lock: () => openSheet("Lock and forget?", `<p>This takes the key and your trips off this device. ${state.waiting ? "<b>Some changes haven’t been sent yet and would be lost.</b> " : ""}They stay in your private database, and saved passes stay here.</p><div class="t-foot">${btn("Lock and forget", "lock-now", "danger")}${btn("Keep it open", "close", "secondary")}</div>`), "lock-now": async () => { local.del(KEY); local.del(T_BOOK); await store.clear(); location.hash = ""; location.reload(); },
};
function step(b, by) { const id = b.dataset.id; draft.stops = draft.stops.map((s) => (s.id === id ? { ...s, nights: Math.max(0, Math.min(365, s.nights + by)) } : s)); draw(true); const same = app.querySelector(`[data-do="${b.dataset.do}"][data-id="${CSS.escape(id)}"]`); (same?.disabled ? app.querySelector(`[data-do="extra"][data-id="${CSS.escape(id)}"]`) : same)?.focus(); }
let leaving = null;
function leave(then) { if (view !== "edit" || !changed()) return then(); leaving = then; openSheet("Leave without saving?", `<p>Your changes to the plan haven’t been saved.</p><div class="t-foot">${btn("Save the plan", "edit-save", "primary")}${btn("Leave them", "edit-drop", "danger")}</div>`); }
document.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-do],[data-go],[data-copy],[data-pin],[data-pass]");
  if (!el || el.disabled) return;
  try {
    if (el.dataset.do) await acts[el.dataset.do]?.(el);
    else if (el.dataset.go) { closeSheet(); goTo(el.dataset.go); }
    else if (el.dataset.pass) openPass(+el.dataset.pass);
    else { const v = el.dataset.copy ?? el.dataset.pin; if (el.dataset.pin) { el.innerHTML = `<small>PIN</small>${esc(v)}`; el.dataset.copy = v; delete el.dataset.pin; } else { try { await navigator.clipboard.writeText(v); toast("Copied " + v); } catch { toast(v); } } }
  } catch (err) { console.error(err); toast(err.message || "Something went wrong"); }
});
document.addEventListener("submit", async (e) => {
  e.preventDefault(); const f = e.target, kind = f.dataset.form;
  try {
    if (kind === "lock") return await unlock(f);
    if (kind === "todo") { const text = f.t.value.trim(); if (!text) return; if (!numbersOk(f, { text })) return; const t = trip(); await commit({ ...t, todo: [...t.todo, { id: newId("todo"), text }] }); draw(true); toast("Added", true); return app.querySelector('[data-form="todo"] input')?.focus(); }
    if (kind === "task") { const title = f.t.value.trim(); if (!title) return; await obCall("create_task", { title, project: trip().name, status: "next", source: "trips" }); toast("Added to Open Brain"); f.reset(); return await loadTasks(); }
    await onSheet?.(f);
  } catch (err) { console.error(err); toast(err.message || "Something went wrong"); }
});
document.addEventListener("change", (e) => { if (e.target.id === "e-start" && draft && e.target.value) { draft.start = e.target.value; draw(true); $("e-start").focus(); } if (e.target.id === "f-kind") { const f = e.target.form, v = Object.fromEntries(new FormData(f)); thingSheet({ ...v, stop: v.stop || undefined }); } });
$("scrim").addEventListener("click", closeSheet);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { if (!$("viewer").hidden) closePass(); else closeSheet(); }
  const box = !$("viewer").hidden ? $("viewer") : !sheet.hidden ? sheet : null;
  if (e.key !== "Tab" || !box) return;
  const all = [...box.querySelectorAll("button,input,select,textarea,a[href],summary")].filter((x) => !x.disabled && x.getClientRects().length), first = all[0], last = all[all.length - 1];
  if (e.shiftKey ? document.activeElement === first || document.activeElement === box : document.activeElement === last) { e.preventDefault(); (e.shiftKey ? last : first)?.focus(); }
});
addEventListener("hashchange", () => { const back = view === "edit" && changed() && location.hash !== hashFor(); if (back) { const to = location.hash; history.pushState(null, "", hashFor()); return leave(() => { location.hash = to; }); } route(); });
addEventListener("beforeunload", (e) => { if (changed()) e.preventDefault(); });
window.sgUnsaved = changed; // read by the frame script in index.html

// ---------- opening ----------
let api = null;
function drawLock(words = "") {
  $("tabs").hidden = $("add").hidden = true;
  app.innerHTML = `<main class="t-lock"><h1>Trips</h1><p>Enter your Trips key. After that your trips are saved on this device and open without signal.</p><form data-form="lock">${`<div class="sr-field"><label for="f-key">Key</label><input type="text" name="username" autocomplete="username" value="trips" hidden><input class="sr-input" type="password" id="f-key" name="key" autocomplete="current-password" autocapitalize="none" spellcheck="false" required><button type="button" class="sr-btn sr-btn-quiet t-small" data-do="show-key" aria-pressed="false">Show what I’ve entered</button></div>`}${words ? `<p class="sr-error" role="alert">${esc(words)}</p>` : ""}<button class="sr-btn sr-btn-primary" type="submit">Open</button></form>${setup.api ? "" : `<p class="t-state">Looking for the October trip page with its passphrase? <a href="/old/">It’s here</a>.</p>`}</main>`;
}
async function unlock(f) {
  const k = f.elements.key.value.replace(/\s+/g, "").toLowerCase(), b = f.querySelector("[type=submit]"); if (!k) return;
  // Trips keys are always 48 characters, 0 to 9 and a to f. Anything else is another saved password, or part of the key.
  if (!/^[0-9a-f]{48}$/.test(k)) return drawLock(k.length === 48 ? "That isn’t the Trips key. It only has the numbers 0 to 9 and the letters a to f." : `That isn’t the Trips key. It has 48 characters, and this has ${k.length}. Your phone may have filled in a different password.`);
  b.setAttribute("aria-busy", "true");
  try { await makeApi(URL_, () => k)("GET", "/trips"); } catch (e) { return drawLock(e.status === 401 ? "That key didn’t open it." : e.status === 0 ? "No signal. The first time needs a connection." : "Something went wrong. Please try again."); }
  local.set(KEY, k); await start();
}
async function start() {
  if (!setup.api && !key()) return drawLock();
  api = setup.api ?? makeApi(URL_, key);
  try { store = setup.store ?? openStore(); await store.all(); } catch { store = memoryStore(); }
  sync = makeSync({ store, api, onState: (s) => { if (s.joined) return void toast(s.both ? `${s.name} was changed on two devices. Where they differed, this one’s kept.` : `${s.name} now has your other device’s changes too.`); state = s; for (const el of document.querySelectorAll(".t-state[data-now]")) el.outerHTML = stateLine(); }, onChange: async () => { await load(); if (sheet.hidden && !draft && $("viewer").hidden && !document.activeElement?.closest?.("[data-form]")) draw(true); } });
  await load(); route();
  loadCoast().then((c) => { coast = c; drawMaps(); });
  const err = await sync.sync(); await load();
  if (!location.hash) { const t0 = today(), on = trips.find((t) => t.start <= t0 && endOf(t) >= t0); if (on) go("days", null, on.id); } else if (!cur) route();
  if (err?.status === 401 && !trips.length) { local.del(KEY); sync = null; drawLock("That key no longer works."); }
}
addEventListener("online", () => { sync?.sync(); drawMaps(); if (cur) { loadTasks(); legsSoon(cur); } });
document.addEventListener("visibilitychange", () => { if (!document.hidden && sync) { sync.sync(); if (view === "days" && sheet.hidden) draw(true); } });
start();
if (!setup.api && "serviceWorker" in navigator) addEventListener("load", () => navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).then((r) => r.active?.postMessage("keep")).catch(() => {}));
