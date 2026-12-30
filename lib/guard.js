// Keeps passport and card numbers out of a trip. The same file runs on the page and on the server
// (supabase/functions/trips/guard.js is a copy; tests/guard.test.js fails if they differ).
//
// findNumbers(text) → [{kind: "card"|"passport"|"maybe", text, at}]
//   card      a payment card number (right length, right start, right check digit)
//   passport  a number beside the word "passport", or the two printed lines of a passport's photo page
//   maybe     nine digits on their own: a UK passport number looks like this, but so do many booking numbers, so ask
// No check catches everything: a passport number with nothing to say what it is looks like a booking reference.

const DIGIT_FORMS = (s) => String(s ?? "").normalize("NFKC").replace(/[\u00a0\u2000-\u200b\u202f]/g, " ").replace(/[\u2010-\u2015\u2212]/g, "-");

function luhn(d) {
  let sum = 0;
  for (let i = 0; i < d.length; i++) { let n = +d[d.length - 1 - i]; if (i % 2) { n *= 2; if (n > 9) n -= 9; } sum += n; }
  return sum % 10 === 0;
}
const CARD = [
  [/^4/, [13, 16, 19]], [/^5[1-5]/, [16]], [/^(222[1-9]|22[3-9]\d|2[3-6]\d\d|27[01]\d|2720)/, [16]], [/^3[47]/, [15]],
  [/^3(0[0-5]|[689])/, [14]], [/^(6011|65|64[4-9])/, [16, 19]], [/^35/, [16]], [/^(50|5[6-8]|6[37])/, [16, 18, 19]],
];
const isCard = (d) => CARD.some(([start, lengths]) => start.test(d) && lengths.includes(d.length)) && luhn(d) && !/^(\d)\1+$/.test(d);
const GROUPS = ["4,4,4,4", "4,4,4,4,3", "4,6,5", "4,6,4", "4,4,4,1", "6,4,4,2"];

const PASSPORT_WORD = /passport|pasaporte|passeport|reisepass|passaporto|passaporte/gi;

export function findNumbers(input) {
  const text = DIGIT_FORMS(input), out = [];
  const urls = [...text.matchAll(/https?:\/\/\S+/gi)].map((m) => [m.index, m.index + m[0].length]);
  const inUrl = (i) => urls.some(([a, b]) => i >= a && i < b);
  const add = (kind, at, t) => { if (!out.some((o) => at < o.at + o.text.length && o.at < at + t.length)) out.push({ kind, at, text: t }); };

  // Cards: one run of digits, or groups printed the way cards print them.
  const tokens = [...text.matchAll(/\d+/g)].map((m) => ({ d: m[0], at: m.index, end: m.index + m[0].length }));
  for (let i = 0; i < tokens.length; i++) {
    if (inUrl(tokens[i].at)) continue;
    if (isCard(tokens[i].d)) { add("card", tokens[i].at, tokens[i].d); continue; }
    let d = tokens[i].d, sizes = String(d.length);
    for (let j = i + 1; j < Math.min(tokens.length, i + 5); j++) {
      if (!/^[\s.\-/]{1,3}$/.test(text.slice(tokens[j - 1].end, tokens[j].at))) break;
      d += tokens[j].d; sizes += "," + tokens[j].d.length;
      if (GROUPS.includes(sizes) && isCard(d)) { add("card", tokens[i].at, text.slice(tokens[i].at, tokens[j].end)); break; }
    }
  }
  // The printed lines on a passport's photo page.
  for (const m of text.matchAll(/P[A-Z<][A-Z<]{3}[A-Z<]{5,}<<[A-Z<]*/g)) add("passport", m.index, m[0]);
  for (const m of text.matchAll(/[A-Z0-9<]{9}\d[A-Z<]{3}\d{7}[MFX<]\d{7}[A-Z0-9<]*/g)) add("passport", m.index, m[0]);
  // A number just after the word passport ("Passport no. 123 456 789", "passport: AB1234567").
  for (const w of text.matchAll(PASSPORT_WORD)) {
    const from = w.index + w[0].length, near = text.slice(from, from + 60).split(/\n\s*\n/)[0];
    for (const m of near.matchAll(/\b(?=[A-Z0-9]*\d{5})[A-Z]{0,3}\d{5,9}[A-Z]?\d{0,2}\b|\b\d{3}[ -]\d{3}[ -]\d{3}\b/gi)) {
      if (/^0\d{9,}/.test(m[0]) || inUrl(from + m.index) || /[+\d]\s*$/.test(near.slice(0, m.index))) continue;
      add("passport", from + m.index, m[0]); break;
    }
  }
  // …or just before it ("123456789 (passport)").
  for (const m of text.matchAll(/\b([A-Z]{0,2}\d{7,9})\b[\s(:,-]{1,4}(?=passport)/gi)) add("passport", m.index, m[1]);
  // Nine digits alone.
  for (const m of text.matchAll(/(?<![\d+][\d ]*)(?<![\w/.-])(\d{9}|\d{3} \d{3} \d{3})(?![\w/-]|[ ]?\d)/g)) if (!inUrl(m.index)) add("maybe", m.index, m[0]);
  return out.sort((a, b) => a.at - b.at);
}

/** Every string in a trip, with where it is: [["things.st-leeds.notes", "…"], …]. Ids, links and phone numbers are walked too. */
export function strings(v, path = "") {
  if (typeof v === "string") return [[path, v]];
  if (typeof v === "number") return [[path, String(v)]];
  if (Array.isArray(v)) {
    const own = v.flatMap((x, i) => strings(x, `${path}.${x && typeof x === "object" && x.id ? x.id : i}`));
    // A label and its value are read together, so ["Passport", "123456789"] is caught.
    if (v.length >= 2 && v.length <= 3 && v.every((x) => typeof x === "string")) own.push([path, v.slice(0, 2).join(": ")]);
    return own;
  }
  if (v && typeof v === "object") return Object.entries(v).flatMap(([k, x]) => (k === "geo" ? [] : strings(x, path ? `${path}.${k}` : k)));
  return [];
}

/** What must never be saved: [{path, kind, text}]. "maybe" is left out unless asked for. */
export function banned(value, { maybe = false } = {}) {
  const out = [];
  for (const [path, s] of strings(value)) for (const f of findNumbers(s)) {
    if (f.kind === "maybe" && (!maybe || /(^|\.)(phone|id)$/.test(path))) continue;
    if (!out.some((o) => o.text === f.text && o.kind === f.kind)) out.push({ path, kind: f.kind, text: f.text });
  }
  return out;
}

/** Take card and passport numbers out of whatever Claude sent back. Returns {value, removed}. */
export function scrub(value) {
  let removed = 0;
  const walk = (v) => {
    if (typeof v === "string") {
      const hits = findNumbers(v).filter((f) => f.kind !== "maybe");
      if (!hits.length) return v;
      let s = DIGIT_FORMS(v);
      for (const h of hits.reverse()) { s = s.slice(0, h.at) + s.slice(h.at + h.text.length); removed++; }
      return s.replace(/\s{2,}/g, " ").trim();
    }
    if (Array.isArray(v)) {
      const w = v.map(walk);
      if (w.length === 2 && w.every((x) => typeof x === "string") && findNumbers(w.join(": ")).some((f) => f.kind !== "maybe")) { removed++; return null; }
      return w.filter((x) => x !== null);
    }
    if (v && typeof v === "object") {
      // {label, value} pairs are read together too.
      if (typeof v.label === "string" && typeof v.value === "string" && findNumbers(v.label + ": " + v.value).some((f) => f.kind !== "maybe")) { removed++; return { ...v, value: "" }; }
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    }
    return v;
  };
  const out = walk(value);
  return { value: out, removed };
}
