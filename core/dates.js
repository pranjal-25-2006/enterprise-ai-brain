const MONTHS = 'january february march april may june july august september october november december'.split(' ');
const DAY = 86400000;
const at = iso => Date.parse(iso + 'T00:00:00Z');
const iso = ms => new Date(ms).toISOString().slice(0, 10);

export const daysBetween = (from, to) => Math.round((at(to) - at(from)) / DAY);
export const addDays = (date, n) => iso(at(date) + n * DAY);

export function addWorkingDays(date, n) {
  let d = date;
  while (n > 0) { d = addDays(d, 1); if (![0, 6].includes(new Date(at(d)).getUTCDay())) n--; }
  return d;
}

export function workingDaysBetween(from, to) {
  let n = 0;
  for (let d = from; d < to;) { d = addDays(d, 1); if (![0, 6].includes(new Date(at(d)).getUTCDay())) n++; }
  return n;
}

export function prettyDate(date) {
  if (!/^\d{4}-\d\d-\d\d$/.test(date || '')) return date || '';
  const [y, m, d] = date.split('-').map(Number);
  const name = MONTHS[m - 1];
  return `${d} ${name[0].toUpperCase()}${name.slice(1)} ${y}`;
}

// "26 January 2027" -> "2027-01-26"
export function datesIn(text) {
  const out = [];
  for (const [, d, m, y] of String(text).matchAll(/\b(\d{1,2}) (january|february|march|april|may|june|july|august|september|october|november|december) (\d{4})\b/gi)) {
    out.push(`${y}-${String(MONTHS.indexOf(m.toLowerCase()) + 1).padStart(2, '0')}-${d.padStart(2, '0')}`);
  }
  return out;
}
