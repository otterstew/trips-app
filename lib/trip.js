// Working out a trip: its dates, its days, what is still to sort, and what a change of plan does. Pure; tested in tests/trip.test.js.
import { KINDS, TRAVEL } from "./format.js";

export const addDays = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const daysBetween = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86400000);
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const LONGMO = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const parts = (iso) => { const d = new Date(iso + "T12:00:00Z"); return { w: d.getUTCDay(), d: d.getUTCDate(), m: d.getUTCMonth(), y: d.getUTCFullYear() }; };
export const day = (iso) => { const p = parts(iso); return `${WD[p.w]} ${p.d} ${MO[p.m]}`; };
export const longDay = (iso) => { const p = parts(iso); return `${LONG[p.w]} ${p.d} ${LONGMO[p.m]}`; };
export const range = (a, b, { week = true, year = false } = {}) => {
  const p = parts(a), q = parts(b), w = (x) => (week ? WD[x.w] + " " : ""), y = year ? " " + q.y : "";
  if (a === b) return `${w(p)}${p.d} ${MO[p.m]}${y}`;
  const same = p.m === q.m && p.y === q.y;
  return `${w(p)}${p.d}${same ? "" : " " + MO[p.m]}${year && p.y !== q.y ? " " + p.y : ""} to ${w(q)}${q.d} ${MO[q.m]}${y}`;
};
export const nights = (n) => `${n} night${n === 1 ? "" : "s"}`;
export const newId = (p = "x") => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const isTravel = (t) => TRAVEL.includes(t.kind);
/** Booked or asked for: its dates are real, so a change of plan never moves them. */
export const isFixed = (t) => t.status === "booked" || t.status === "pending";

/** The stops with the day each is reached and left. */
export function stopsOf(trip) {
  let at = trip.start;
  return trip.stops.map((s) => { const arrive = at; at = addDays(at, s.nights); return { ...s, arrive, leave: at }; });
}
export const endOf = (trip) => addDays(trip.start, trip.stops.reduce((n, s) => n + s.nights, 0));
export const allNights = (trip) => trip.stops.reduce((n, s) => n + s.nights, 0);

/** The stop you are at on a date (on a day you move on, the one you reach), or null outside the trip. */
export function stopOn(trip, date) {
  if (date < trip.start || date > endOf(trip)) return null;
  return stopsOf(trip).filter((s) => s.arrive <= date).pop() ?? null;
}
/** Which stop a thing hangs from when the plan moves: its own, else the one its date falls in. */
function anchorOf(trip, t) {
  if (t.stop) return t.stop;
  if (!t.date) return null;
  if (isTravel(t) && t.kind !== "car" && t.date === endOf(trip) && allNights(trip)) return "end";
  return stopOn(trip, t.date)?.id ?? (t.date > endOf(trip) ? "end" : trip.stops[0]?.id ?? null);
}

/**
 * Change the start, the stops or their nights, and move everything not booked along with them.
 * Booked things stay on their dates: clashes() says which no longer fit.
 */
export function replan(trip, { start = trip.start, stops = trip.stops } = {}) {
  const next = { ...trip, start, stops };
  const before = Object.fromEntries(stopsOf(trip).map((s) => [s.id, s])), after = Object.fromEntries(stopsOf(next).map((s) => [s.id, s]));
  const wasEnd = endOf(trip), isEnd = endOf(next), clamp = (d, lo, hi) => (d < lo ? lo : d > hi ? hi : d);
  next.things = trip.things.filter((t) => !t.stop || t.stop === "end" || after[t.stop] || !before[t.stop]).map((t) => {
    if (!t.date || isFixed(t)) return t;
    const a = anchorOf(trip, t);
    if (a === "end") { const by = daysBetween(wasEnd, isEnd); return by ? move(t, by) : t; }
    const b = before[a], n = after[a];
    if (!b || !n) return t;
    if (t.kind === "stay" && t.date === b.arrive && t.endDate === b.leave) return n.leave > n.arrive ? { ...t, date: n.arrive, endDate: n.leave } : { ...t, date: n.arrive, endDate: addDays(n.arrive, 1) };
    const m = move(t, daysBetween(b.arrive, n.arrive));
    if (t.kind === "plan" && t.date <= b.leave && m.date > n.leave) return { ...m, date: clamp(m.date, n.arrive, n.leave), ...(m.endDate ? { endDate: clamp(m.endDate, n.arrive, n.leave) } : {}) };
    return m;
  });
  if (trip.days) {
    const days = {};
    for (const [date, d] of Object.entries(trip.days).sort()) {
      const s = stopOn(trip, date), last = date === wasEnd;
      const to = last ? isEnd : s && after[s.id] ? clamp(addDays(date, daysBetween(before[s.id].arrive, after[s.id].arrive)), after[s.id].arrive, after[s.id].leave) : null;
      if (!to) continue; // the stop has gone, and its days with it
      days[to] = days[to] ? { ...days[to], steps: [...(days[to].steps ?? []), ...(d.steps ?? [])] } : d;
    }
    if (Object.keys(days).length) next.days = days; else delete next.days;
  }
  return next;
}
const move = (t, by) => (by ? { ...t, date: addDays(t.date, by), ...(t.endDate ? { endDate: addDays(t.endDate, by) } : {}) } : t);

/** Booked things whose dates no longer match the plan: [{thing, why}]. */
export function clashes(trip) {
  const at = Object.fromEntries(stopsOf(trip).map((s) => [s.id, s])), end = endOf(trip), out = [];
  for (const t of trip.things) {
    if (!isFixed(t) || !t.date) continue;
    const s = at[t.stop], arrives = t.endDate ?? t.date;
    let why = null;
    if (t.kind === "stay" && s && (t.date < s.arrive || (t.endDate ?? t.date) > s.leave)) why = `booked for ${range(t.date, t.endDate ?? t.date)}, but you’re in ${s.name} ${s.arrive === s.leave ? "on" : "from"} ${range(s.arrive, s.leave)}`;
    else if (t.kind === "plan" && s && (t.date < s.arrive || t.date > s.leave)) why = `booked for ${day(t.date)}, but you’re in ${s.name} ${s.arrive === s.leave ? "on" : "from"} ${range(s.arrive, s.leave)}`;
    else if (isTravel(t) && t.kind !== "car" && s && arrives !== s.arrive) why = `gets in on ${day(arrives)}, but you reach ${s.name} on ${day(s.arrive)}`;
    else if (isTravel(t) && t.kind !== "car" && t.stop === "end" && t.date !== end) why = `leaves on ${day(t.date)}, but the trip ends on ${day(end)}`;
    else if (!why && (t.date < trip.start && !isTravel(t) || t.date > end)) why = `booked for ${day(t.date)}, outside the trip`;
    if (why) out.push({ thing: t, why });
  }
  return out;
}
/** The clashes a change would bring in, so the page can ask first. */
export const newClashes = (before, after) => { const had = new Set(clashes(before).map((c) => c.thing.id)); return clashes(after).filter((c) => !had.has(c.thing.id)); };

/** Nights at a stop with nowhere to sleep: [{from, nights}]. A stay still to sort counts as nowhere, but isn't listed twice. */
export function roomless(trip, s) {
  if (s.noRoom) return [];
  const out = [];
  for (let d = s.arrive; d < s.leave; d = addDays(d, 1)) {
    const has = trip.things.some((t) => t.date && ((t.kind === "stay" && t.date <= d && (t.endDate ?? addDays(t.date, 1)) > d) || (isTravel(t) && t.kind !== "car" && t.endDate && t.date <= d && t.endDate > d)));
    if (has) continue;
    const last = out[out.length - 1];
    if (last && addDays(last.from, last.nights) === d) last.nights++; else out.push({ from: d, nights: 1 });
  }
  return out;
}

/** Everything still to sort, his own list first: [{id, text, sub?, link?, done?, go?, own}]. */
export function toSort(trip, today = "") {
  const own = trip.todo.map((x) => ({ ...x, own: true }));
  if (today > endOf(trip)) return own;
  const at = Object.fromEntries(stopsOf(trip).map((s) => [s.id, s])), out = [];
  for (const c of clashes(trip)) out.push({ id: "clash-" + c.thing.id, text: `Change ${c.thing.title}, or the plan`, sub: c.why[0].toUpperCase() + c.why.slice(1), go: "thing:" + c.thing.id, clash: true });
  for (const s of Object.values(at)) for (const r of roomless(trip, s)) out.push({ id: `room-${s.id}-${r.from}`, text: `A room in ${s.name}`, sub: `${nights(r.nights)} from ${day(r.from)}`, go: "room:" + s.id });
  for (const t of trip.things) if (t.status === "todo") out.push({ id: "thing-" + t.id, text: t.title, sub: [at[t.stop]?.name, t.date && day(t.date)].filter(Boolean).join(", "), go: "thing:" + t.id });
  return [...out, ...own];
}

/** The travel booked into a stop, if any. */
export const travelInto = (trip, stopId) => trip.things.find((t) => isTravel(t) && t.kind !== "car" && t.stop === stopId);
export const legWords = (leg) => (leg?.mi || leg?.mins ? [leg.mi ? `${Math.round(leg.mi)} mi` : "", leg.mins ? (leg.by === "own" ? "" : "about ") + forLong(leg.mins) : ""].filter(Boolean).join(", ") : "");
export const forLong = (m) => { const r = m >= 90 ? Math.round(m / 15) * 15 : Math.round(m / 5) * 5 || m; const h = Math.floor(r / 60), x = r % 60; return h ? `${h} hr${x ? ` ${x} min` : ""}` : `${x} min`; };

const clock = (s) => { const m = /\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/.exec(s ?? ""); return m ? m[1].padStart(2, "0") + ":" + m[2] : ""; };

/** The trip day by day: [{date, title, at, night, steps: [{time, text, sub, go, dot, order}]}]. */
export function daysOf(trip) {
  const stops = stopsOf(trip), end = endOf(trip), out = [];
  const byId = Object.fromEntries(trip.things.map((t) => [t.id, t]));
  for (let d = trip.start; d <= end; d = addDays(d, 1)) {
    const hand = trip.days?.[d], byHand = !!hand?.steps?.length, steps = [];
    if (byHand) for (const [i, [time, words, go]] of hand.steps.entries()) steps.push({ time, text: words, go: go || "", dot: !!go, order: clock(time) || steps[i - 1]?.order || "00:00", hand: true });
    const add = (t, time, words, sub, order) => steps.push({ time: time || "", text: words, sub: sub || "", go: "thing:" + t.id, dot: true, order: time || order, status: t.status });
    for (const t of trip.things) {
      if (byHand && t.inDays) continue;
      const late = t.status === "todo" ? "To sort" : t.status === "pending" ? "Requested" : "";
      if (t.kind === "stay") {
        if (t.date === d) add(t, "", `Check in: ${t.title}`, [t.checkin, late].filter(Boolean).join(". "), clock(t.checkin) || "15:00");
        if (t.endDate === d) add(t, "", `Check out: ${t.title}`, t.checkout, clock(t.checkout) || "10:00");
      } else if (t.kind === "car") {
        if (t.date === d) add(t, t.time, `Collect the car${t.from ? ", " + t.from : ""}`, late, "11:00");
        if (t.endDate === d) add(t, t.endTime, `Return the car${t.to ? ", " + t.to : ""}`, "", "11:30");
      } else if (isTravel(t)) {
        if (t.date === d) add(t, t.time, [t.title, t.number && !t.title.includes(t.number) ? `(${t.number})` : ""].filter(Boolean).join(" "), [t.endTime ? `Gets in ${t.endTime}${t.endDate && t.endDate !== d ? ", " + day(t.endDate) : ""}` : "", late].filter(Boolean).join(". "), "12:00");
        if (t.endDate === d && t.endDate !== t.date) add(t, t.endTime, `Arrive${t.to ? " in " + t.to : ""}`, t.title, "08:00");
      } else if (t.date === d) add(t, t.time, t.title, [t.endTime ? `Until ${t.endTime}` : "", late, !late && t.status === "booked" ? "Booked" : ""].filter(Boolean).join(". "), "13:00");
    }
    const here = stops.filter((s) => s.arrive <= d).pop() ?? null;
    for (const [i, s] of stops.entries()) if (i && s.arrive === d && !byHand && !travelInto(trip, s.id)) steps.push({ time: "", text: `${{ train: "Train", flight: "Fly", sailing: "Sail", bus: "Bus", walk: "Walk" }[s.leg?.mode] ?? "Drive"} to ${s.name}`, sub: legWords(s.leg), go: "stop:" + s.id, dot: false, order: "12:01" });
    if (!byHand || steps.some((s) => !s.hand)) steps.sort((a, b) => a.order.localeCompare(b.order));
    const from = stops.filter((s) => s.leave === d && s.arrive < d).pop(), title = hand?.title || (here && from && from.id !== here.id ? `${from.name} to ${here.name}` : here?.name || trip.name);
    const night = trip.things.find((t) => t.kind === "stay" && t.date <= d && t.endDate > d);
    out.push({ date: d, title, stop: here, night: night ?? null, steps, thing: byId });
  }
  return out;
}

/** While away: today, and the first timed thing still to come. */
export function nextUp(trip, today, now) {
  const all = daysOf(trip), d = all.find((x) => x.date === today);
  if (!d) return null;
  const n = d.steps.find((s) => /^\d\d:\d\d$/.test(s.time) && s.time >= now);
  return { day: d, step: n ?? null };
}

export function counts(trip) { return { booked: trip.things.filter((t) => t.status === "booked").length, nights: allNights(trip) }; }

/** Where a new thing most likely belongs: by the place it names, else by its date. */
export function guessStop(trip, t, placeName = "") {
  const plain = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\bsaint\b/g, "st").replace(/[^a-z0-9]+/g, " ").trim();
  const stops = stopsOf(trip), want = plain(placeName);
  if (isTravel(t) && t.kind !== "car") {
    const to = plain([placeName, t.to].join(" ")), arrives = t.endDate ?? t.date;
    const named = stops.filter((s) => to.includes(plain(s.name)));
    const best = named.find((s) => s.arrive === arrives) ?? named[0] ?? stops.find((s) => s.arrive === arrives && arrives !== endOf(trip));
    if (best) return best.id;
    return t.date === endOf(trip) ? "end" : undefined;
  }
  if (want) {
    const named = stops.filter((s) => plain(s.name) === want || want.includes(plain(s.name)) || plain(s.name).includes(want));
    const best = named.find((s) => !t.date || (s.arrive <= t.date && t.date <= s.leave)) ?? named[0];
    if (best) return best.id;
  }
  if (t.kind === "stay" && t.date) return stops.find((s) => s.arrive <= t.date && t.date < s.leave)?.id;
  return t.date ? stopOn(trip, t.date)?.id : undefined;
}
export { KINDS };
