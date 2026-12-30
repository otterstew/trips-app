// The trip format, version 2, and the one place that decides what may be kept.
// The same file runs on the page and on the server (a copy; tests/format.test.js fails if they differ).
//
// trip = {
//   v: 2, id, name, start: "YYYY-MM-DD", people: [name],
//   stops: [{id, name, lat?, lon?, nights, noRoom?, notes?, map?, contacts?: [[label, href, text?]], leg?: {mode, mi?, mins?, by?, from?, geo?}}]
//       In order. The dates are never stored: they come from start and the nights before each stop.
//       leg is the way into this stop from the one before.
//   things: [{id, kind, title, status, stop?, date?, time?, endDate?, endTime?, …}]
//       kind: stay | flight | train | sailing | bus | car | plan.
//       stop: the stop it belongs to. For travel, the stop it takes you to, or "end" for the way home.
//       A stay's date and endDate are check-in and check-out.
//   todo: [{id, text, link?, done?}],  costs?: [[label, amount]],
//   days?: {"YYYY-MM-DD": {title?, steps?: [[time, text, "kind:id"]]}}   days written by hand; other days build themselves
// }
// There is no field for a passport or card number, and guard.js looks for them in every other field.

export const KINDS = { stay: "Stay", flight: "Flight", train: "Train", sailing: "Sailing", bus: "Bus", car: "Hire car", plan: "Plan" };
export const TRAVEL = ["flight", "train", "sailing", "bus", "car"];
export const STATUS = { booked: "Booked", pending: "Requested", todo: "To sort", open: "Drop in", try: "Try on the day", info: "Note" };
export const MODES = ["drive", "train", "flight", "sailing", "bus", "walk"];

const isDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T12:00:00Z")) && new Date(s + "T12:00:00Z").toISOString().slice(0, 10) === s;
const isTime = (s) => typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const text = (v, max) => (v == null ? "" : String(v).replace(/[\u0000-\u0008\u000b-\u001f]/g, " ").trim().slice(0, max));
const id = (v) => { const s = String(v ?? ""); return /^[a-zA-Z0-9_-]{1,64}$/.test(s) ? s : ""; };
const num = (v, lo, hi) => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : undefined);
/** Only links that open a page, a call, an email or a map. */
export const safeLink = (s) => { const t = String(s ?? "").trim(); return /^(https?:\/\/|tel:|mailto:)/i.test(t) ? t.slice(0, 1000) : ""; };
const pairs = (v, max = 30) => (Array.isArray(v) ? v : []).filter(Array.isArray).map((p) => [text(p[0], 80), text(p[1], 600)]).filter((p) => p[0] || p[1]).slice(0, max);
const links = (v) => (Array.isArray(v) ? v : []).filter(Array.isArray).map((p) => { const l = [text(p[0], 80), safeLink(p[1])]; if (p[2]) l.push(text(p[2], 120)); return l; }).filter((p) => p[1]).slice(0, 20);
const put = (o, k, v) => { if (v !== undefined && v !== "" && v !== false && v !== null && !(Array.isArray(v) && !v.length)) o[k] = v; };

const THING_TEXT = { carrier: 80, number: 40, from: 120, to: 120, seats: 200, vehicle: 120, checkin: 60, checkout: 60, room: 200, address: 300, phone: 40, pin: 20, price: 80, pay: 200, cancelText: 160, parking: 400, detail: 2000, notes: 4000 };

export function cleanThing(t) {
  const o = { id: id(t?.id), kind: KINDS[t?.kind] ? t.kind : "plan", title: text(t?.title, 160), status: STATUS[t?.status] ? t.status : "todo" };
  if (!o.id) return null;
  put(o, "stop", id(t.stop));
  for (const k of ["date", "endDate", "cancel"]) if (isDate(t[k])) o[k] = t[k];
  for (const k of ["time", "endTime"]) if (isTime(t[k])) o[k] = t[k];
  if (o.date && o.endDate && o.endDate < o.date) delete o.endDate;
  for (const [k, max] of Object.entries(THING_TEXT)) put(o, k, text(t[k], max));
  put(o, "breakfast", t.breakfast === true);
  put(o, "inDays", t.inDays === true); // already told in a day written by hand
  put(o, "refs", pairs(t.refs, 6)); put(o, "facts", pairs(t.facts)); put(o, "links", links(t.links));
  if (!o.title) o.title = KINDS[o.kind];
  return o;
}

export function cleanStop(s) {
  const o = { id: id(s?.id), name: text(s?.name, 80), nights: Math.round(num(s?.nights, 0, 365) ?? 1) };
  if (!o.id || !o.name) return null;
  if (num(s.lat, -90, 90) !== undefined && num(s.lon, -180, 180) !== undefined) { o.lat = s.lat; o.lon = s.lon; }
  put(o, "noRoom", s.noRoom === true); put(o, "notes", text(s.notes, 4000)); put(o, "map", text(s.map, 300)); put(o, "contacts", links(s.contacts));
  if (s.leg && typeof s.leg === "object") {
    const l = {}; put(l, "mode", MODES.includes(s.leg.mode) ? s.leg.mode : undefined); put(l, "mi", num(s.leg.mi, 0, 20000)); put(l, "mins", num(s.leg.mins, 0, 20000));
    put(l, "by", ["map", "own"].includes(s.leg.by) ? s.leg.by : undefined); put(l, "from", text(s.leg.from, 80));
    if (Array.isArray(s.leg.geo)) put(l, "geo", s.leg.geo.filter((p) => Array.isArray(p) && num(p[0], -180, 180) !== undefined && num(p[1], -90, 90) !== undefined).map((p) => [p[0], p[1]]).slice(0, 400));
    if (Object.keys(l).length) o.leg = l;
  }
  return o;
}

/** Any trip → a tidy one holding only the fields above. Throws a plain-words Error when it can't be one. */
export function cleanTrip(t) {
  const o = { v: 2, id: id(t?.id), name: text(t?.name, 80), start: t?.start };
  if (!o.id) throw new Error("the trip has no id");
  if (!o.name) throw new Error("the trip needs a name");
  if (!isDate(o.start)) throw new Error("the trip needs a start date");
  put(o, "people", (Array.isArray(t.people) ? t.people : []).map((p) => text(p, 60)).filter(Boolean).slice(0, 20));
  const once = (list) => { const seen = new Set(); return list.filter((x) => x && !seen.has(x.id) && seen.add(x.id)); };
  o.stops = once((Array.isArray(t.stops) ? t.stops : []).map(cleanStop)).slice(0, 60);
  o.things = once((Array.isArray(t.things) ? t.things : []).map(cleanThing)).slice(0, 400);
  const known = new Set([...o.stops.map((s) => s.id), "end"]);
  for (const x of o.things) if (x.stop && !known.has(x.stop)) delete x.stop;
  o.todo = once((Array.isArray(t.todo) ? t.todo : []).map((x) => { const d = { id: id(x?.id), text: text(x?.text, 1000) }; if (!d.id || !d.text) return null; put(d, "link", safeLink(x.link)); put(d, "done", x.done === true); return d; })).slice(0, 200);
  put(o, "costs", pairs(t.costs, 40));
  if (t.days && typeof t.days === "object") {
    const days = {};
    for (const [date, d] of Object.entries(t.days).slice(0, 400)) {
      if (!isDate(date)) continue;
      const x = {}; put(x, "title", text(d?.title, 160));
      put(x, "steps", (Array.isArray(d?.steps) ? d.steps : []).filter(Array.isArray).map((s) => [text(s[0], 20), text(s[1], 400), text(s[2], 80)]).filter((s) => s[1]).slice(0, 60));
      if (Object.keys(x).length) days[date] = x;
    }
    if (Object.keys(days).length) o.days = days;
  }
  return o;
}
