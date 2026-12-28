// Text handling shared by indexing and querying. No dependencies, runs in Node and the browser.
const STOP = new Set(('a an and are as at be been but by can could did do does for from had has have how i if in into is it its me my of on or our ' +
  'should so than that the their them then there these they this to was we were what when where which who whom why will with would you your about any us tell show give').split(' '));

// Business synonyms: each group is searched as one idea.
const GROUPS = [
  ['late', 'delay', 'delayed', 'overdue', 'slip', 'behind'],
  ['customer', 'client', 'account'],
  ['supplier', 'vendor'],
  ['invoice', 'bill', 'billed', 'billing'],
  ['discount', 'rebate'],
  ['order', 'orders', 'purchase'],
  ['stock', 'inventory', 'shortage'],
  ['salary', 'compensation', 'wage'],
  ['pay', 'payment', 'paid'],
  ['backup', 'alternative', 'replacement', 'replaces', 'second'],
  ['fall', 'fell', 'drop', 'down', 'decrease'],
  ['require', 'requires', 'requirement', 'minimum'],
  ['flight', 'travel', 'trip'],
  ['fast', 'quick', 'response', 'hours'],
  ['renewal', 'renew', 'renewing'],
  ['holiday', 'leave', 'vacation'],
  ['penalty', 'charge', 'charges', 'fine'],
  ['pipeline', 'deal', 'opportunity'],
  ['deliver', 'delivery', 'ship', 'shipping']
];

export function stem(w) {
  if (/\d/.test(w) || w.length < 4) return w;
  for (const [suffix, keep] of [['ies', 'y'], ['ing', ''], ['ed', ''], ['es', ''], ['s', ''], ['e', '']]) {
    if (w.endsWith(suffix) && w.length - suffix.length >= 3 && !w.endsWith('ss')) return w.slice(0, -suffix.length) + keep;
  }
  return w;
}

const RELATED = new Map();
for (const g of GROUPS) for (const w of g) RELATED.set(stem(w), [...new Set([...(RELATED.get(stem(w)) || []), ...g.map(stem)])]);

export const related = term => RELATED.get(term) || [];

export function tokens(text) {
  const words = String(text).toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) || [];
  const out = [];
  for (const w of words) {
    if (STOP.has(w)) continue;
    out.push(stem(w));
    // "KX-400" is found by "kx-400", and "mag-drive" also by "drive".
    if (w.includes('-')) for (const part of w.split('-')) if (part.length > 2 && !/^\d+$/.test(part)) out.push(stem(part));
  }
  return out;
}

// Query terms with a weight: 1 for the words typed, less for synonyms.
export function queryTerms(text) {
  const terms = new Map();
  for (const t of tokens(text)) {
    terms.set(t, 1);
    for (const r of related(t)) if (!terms.has(r)) terms.set(r, 0.45);
  }
  return terms;
}

export class Bm25 {
  constructor() { this.docs = new Map(); this.df = new Map(); this.total = 0; }

  add(id, title, body) {
    const tf = new Map();
    const count = (list, weight) => { for (const t of list) tf.set(t, (tf.get(t) || 0) + weight); };
    const head = tokens(title), text = tokens(body);
    count(head, 2); count(text, 1);
    const length = head.length + text.length;
    this.docs.set(id, { tf, length });
    this.total += length;
    for (const t of tf.keys()) this.df.set(t, (this.df.get(t) || 0) + 1);
  }

  idf(term) { const df = this.df.get(term) || 0; return Math.log(1 + (this.docs.size - df + 0.5) / (df + 0.5)); }

  score(terms, id) {
    const doc = this.docs.get(id);
    if (!doc) return 0;
    const avg = this.total / this.docs.size || 1;
    let s = 0;
    for (const [t, w] of terms) {
      const f = doc.tf.get(t);
      if (!f) continue;
      s += w * this.idf(t) * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * doc.length / avg));
    }
    return s;
  }
}
