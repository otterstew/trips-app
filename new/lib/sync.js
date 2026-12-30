// Trips on this device, and keeping them in step with the private database.
// Every change is saved here first and sent when there is signal. If the same trip was changed on
// another device meanwhile, merge3 puts both sets of changes together.

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** base → mine and base → theirs, joined. Where both changed the same thing, mine wins and is counted. */
export function merge3(base, mine, theirs) {
  let both = 0;
  const pick = (b, m, t) => { if (same(m, t) || same(t, b)) return m; if (same(m, b)) return t; both++; return m; };
  const listed = (b = [], m = [], t = []) => {
    const of = (l) => new Map(l.map((x) => [x.id, x])), B = of(b), M = of(m), T = of(t), keep = new Map();
    for (const id of new Set([...M.keys(), ...T.keys()])) {
      const x = B.get(id), y = M.get(id), z = T.get(id);
      if (y && z) keep.set(id, pick(x, y, z));
      else if (!x) keep.set(id, y ?? z);                      // new on one side
      else if (y ? !same(y, x) : !same(z, x)) keep.set(id, y ?? z); // deleted on one side, changed on the other: keep it
    }
    const ids = (l) => l.map((x) => x.id).filter((id) => B.has(id)), moved = !same(ids(m).filter((id) => T.has(id)), ids(b).filter((id) => M.has(id) && T.has(id)));
    const [first, second] = moved ? [m, t] : [t, m], order = first.map((x) => x.id);
    second.forEach((x, i) => { if (!order.includes(x.id)) { const prev = second[i - 1]?.id; order.splice(prev ? order.indexOf(prev) + 1 : 0, 0, x.id); } });
    return order.filter((id) => keep.has(id)).map((id) => keep.get(id));
  };
  const out = {};
  for (const k of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
    if (k === "stops" || k === "things" || k === "todo") out[k] = listed(base?.[k], mine[k], theirs[k]);
    else if (k === "days") {
      const d = {};
      for (const date of new Set([...Object.keys(mine.days ?? {}), ...Object.keys(theirs.days ?? {})])) { const v = pick(base?.days?.[date], mine.days?.[date], theirs.days?.[date]); if (v) d[date] = v; }
      if (Object.keys(d).length) out.days = d;
    } else { const v = pick(base?.[k], mine[k], theirs[k]); if (v !== undefined) out[k] = v; }
  }
  return { trip: out, both };
}

/** Rows in IndexedDB: {id, data, base, rev, dirty, n}. data null: deleted here, not yet sent. */
export function openStore(name = "trips-data") {
  let dbp = null;
  const open = () => (dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open(name, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("trips", { keyPath: "id" });
    r.onsuccess = () => res(r.result); r.onerror = () => { dbp = null; rej(r.error); };
  }));
  const tx = async (mode, fn) => { const db = await open(); return new Promise((res, rej) => { const t = db.transaction("trips", mode), out = fn(t.objectStore("trips")); t.oncomplete = () => res(out?.result); t.onerror = t.onabort = () => rej(t.error); }); };
  return { all: () => tx("readonly", (s) => s.getAll()), get: (id) => tx("readonly", (s) => s.get(id)), put: (row) => tx("readwrite", (s) => s.put(row)), del: (id) => tx("readwrite", (s) => s.delete(id)), clear: () => tx("readwrite", (s) => s.clear()) };
}
export function memoryStore(rows = []) {
  const m = new Map(rows.map((r) => [r.id, r])), copy = (x) => (x === undefined ? undefined : structuredClone(x));
  return { all: async () => copy([...m.values()]), get: async (id) => copy(m.get(id)), put: async (r) => void m.set(r.id, copy(r)), del: async (id) => void m.delete(id), clear: async () => m.clear() };
}

/** The server, spoken to with the key. Errors carry .status (0: no signal). */
export function makeApi(url, getKey, fetchFn = (...a) => fetch(...a)) {
  return async (method, path, body) => {
    let r;
    try { r = await fetchFn(url + path, { method, headers: { "x-trips-key": getKey(), ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); }
    catch { throw Object.assign(new Error("No signal"), { status: 0 }); }
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(out.error || "HTTP " + r.status), { status: r.status, body: out });
    return out;
  };
}

/** Saves here, sends when it can. onChange() after anything moves; onState({waiting, error, joined}). */
export function makeSync({ store, api, onChange = () => {}, onState = () => {} }) {
  let running = null, again = false, writes = Promise.resolve();
  // One write at a time, so a save made while a send is landing is never lost.
  const locked = (fn) => (writes = writes.then(fn, fn));
  const save = (id, data) => locked(async () => { const r = (await store.get(id)) ?? { id, base: null, rev: 0, n: 0 }; await store.put({ ...r, data, dirty: true, n: (r.n || 0) + 1 }); });
  const waiting = async () => (await store.all()).filter((r) => r.dirty).length;

  async function send(row, tries = 3) {
    const n = row.n;
    try {
      const out = row.data ? await api("PUT", "/trips/" + row.id, { data: row.data, base: row.rev }) : row.rev ? await api("DELETE", "/trips/" + row.id, { base: row.rev }) : { rev: 0 };
      await locked(async () => {
        const now = await store.get(row.id);
        if (!now) return;
        if (!row.data && now.n === n) return store.del(row.id);
        await store.put({ ...now, rev: out.rev, base: row.data ? out.data ?? row.data : null, dirty: now.n !== n });
      });
    } catch (e) {
      if (e.status !== 409 || !tries) throw e;
      await join(row.id, e.body.row);
      const now = await store.get(row.id);
      if (now?.dirty) await send(now, tries - 1);
    }
  }
  /** The other device got there first: put the two together, ready to send again. */
  const join = (id, theirs) => locked(async () => {
    const now = await store.get(id);
    if (!now) return;
    if (!theirs || theirs.deleted) { // deleted elsewhere: a change made here keeps the trip
      if (now.data && now.dirty) await store.put({ ...now, rev: theirs?.rev ?? 0, base: null }); else await store.del(id);
      return;
    }
    if (!now.data) return void (await store.put({ ...now, data: theirs.data, base: theirs.data, rev: theirs.rev, dirty: false, n: now.n + 1 })); // deleted here, changed there: keep it
    const { trip, both } = merge3(now.base, now.data, theirs.data);
    await store.put({ ...now, data: trip, base: theirs.data, rev: theirs.rev, dirty: !same(trip, theirs.data), n: now.n + 1 });
    onState({ joined: true, both, name: trip.name });
  });

  async function once() {
    const { trips } = await api("GET", "/trips");
    const there = new Map(trips.map((t) => [t.id, t])), problems = [], here = await store.all(), had = new Set(here.map((r) => r.id));
    for (const r of here) {
      const t = there.get(r.id);
      if (r.dirty) { try { if (t ? t.rev !== r.rev : r.rev) await join(r.id, t); const now = await store.get(r.id); if (now?.dirty) await send(now); } catch (e) { if (e.status === 0 || e.status === 401) throw e; problems.push(e); } }
      else if (!t || t.deleted) await locked(async () => { const now = await store.get(r.id); if (now && !now.dirty) await store.del(r.id); });
      else if (t.rev !== r.rev) await locked(async () => { const now = await store.get(r.id); if (now && !now.dirty) await store.put({ ...now, data: t.data, base: t.data, rev: t.rev }); });
    }
    for (const t of trips) if (!t.deleted && !had.has(t.id)) await locked(async () => { if (!(await store.get(t.id))) await store.put({ id: t.id, data: t.data, base: t.data, rev: t.rev, dirty: false, n: 0 }); });
    if (problems.length) throw problems[0];
  }
  function sync() {
    if (running) { again = true; return running; }
    running = (async () => {
      let error = null;
      try { do { again = false; await once(); } while (again); } catch (e) { error = e; }
      running = null;
      onState({ waiting: await waiting(), error });
      onChange();
      return error;
    })();
    return running;
  }
  return { save, remove: (id) => save(id, null), sync, waiting };
}
