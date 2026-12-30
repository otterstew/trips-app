// Boarding passes, QR codes and his own photos. They stay on this device: never sent to the database or to Claude.
// Same store, name and keys as the old page ("travel:fl-out", "stay:…", "place:…", "cover"), so what is saved already still shows.
let dbp = null;
const open = () => (dbp ??= new Promise((res, rej) => {
  const r = indexedDB.open("trips-passes", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("passes", { keyPath: "id", autoIncrement: true }).createIndex("trip", "trip");
  r.onsuccess = () => res(r.result); r.onerror = () => { dbp = null; rej(r.error); };
}));
const tx = async (mode, fn) => { const db = await open(); return new Promise((res, rej) => { const t = db.transaction("passes", mode), out = fn(t.objectStore("passes")); t.oncomplete = () => res(out?.result); t.onerror = t.onabort = () => rej(t.error); }); };
export const passDb = { forTrip: (id) => tx("readonly", (s) => s.index("trip").getAll(id)), add: (r) => tx("readwrite", (s) => s.add(r)), put: (r) => tx("readwrite", (s) => s.put(r)), del: (id) => tx("readwrite", (s) => s.delete(id)) };
export const isPhoto = (p) => p.key === "cover" || p.key.startsWith("photo:");

/** Big pictures are made smaller, but passes stay large enough (2000px) for their codes to scan. */
export async function shrink(file, { max = 2000, over = 1.5e6, quality = 0.92 } = {}) {
  if (file.size < over) return file;
  try {
    const bmp = await createImageBitmap(file), k = Math.min(1, max / Math.max(bmp.width, bmp.height)), c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k); c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise((r) => c.toBlob((b) => r(b || file), "image/jpeg", quality));
  } catch { return file; }
}
