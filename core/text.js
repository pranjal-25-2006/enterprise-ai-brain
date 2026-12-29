// Text handling shared by indexing and querying. No dependencies, runs in Node and the browser.
const STOP = new Set(('a an and are as at be been but by can could did do does for from had has have how i if in into is it its me my of on or our ' +
  'should so than that the their them then there these they this to was we were what when where which who whom whose why will with would you your about any us tell show give').split(' '));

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
  ['leave', 'leaving', 'departure', 'depart', 'quit', 'resign', 'retire'],
  ['replace', 'successor', 'replacement', 'replacing'],
  ['result', 'performance', 'figures', 'revenue'],
  ['expire', 'valid', 'hold', 'holds', 'end', 'lapse', 'finish', 'until', 'last'],
  ['answer', 'reply', 'respond', 'response', 'writing'],
  ['penalty', 'charge', 'charges', 'fine'],
  ['pipeline', 'deal', 'opportunity'],
  ['deliver', 'delivery', 'ship', 'shipping', 'arrive', 'arriving'],
  ['cost', 'price', 'quote', 'fee', 'rate'],
  ['approve', 'approval', 'permission', 'authorise', 'authorize', 'consent', 'clearance'],
  ['safe', 'approved', 'suitable', 'allowed', 'permitted', 'certified', 'fit'],
  ['margin', 'profit', 'profitability'],
  ['revenue', 'turnover', 'sales', 'income'],
  ['cash', 'money', 'funds'],
  ['bank', 'lender', 'loan', 'covenant', 'lending'],
  ['old', 'previous', 'former', 'earlier'],
  ['competitor', 'competition', 'rival', 'vendor'],
  ['least', 'minimum', 'fewest'],
  ['most', 'maximum', 'cap', 'limit', 'ceiling'],
  ['build', 'assembly', 'assemble', 'manufacture'],
  ['guarantee', 'warranty', 'covered', 'cover'],
  ['broken', 'fault', 'failure', 'fail', 'defect', 'defective'],
  ['shutdown', 'shut', 'shuts', 'close', 'closing', 'closed', 'closure'],
  ['contract', 'agreement', 'terms'],
  ['salary', 'pay', 'earn', 'base', 'wage'],
  ['employee', 'staff', 'employees'],
  ['engineer', 'technician', 'repair'],
  ['refund', 'credit', 'compensation', 'reimburse'],
  ['scarce', 'short', 'shortage', 'limited'],
  ['priority', 'priorities', 'goal', 'goals', 'focus', 'objective'],
  ['visit', 'meeting', 'meet'],
  ['leak', 'leaking', 'problem', 'trouble', 'issue'],
  ['happy', 'satisfied', 'pleased', 'like'],
  ['move', 'rebook', 'reschedule', 'postpone', 'change'],
  ['sequence', 'order', 'priority'],
  ['confirm', 'confirmation', 'confirmed'],
  ['promise', 'promised', 'agreed', 'told'],
  ['reason', 'because', 'cause'],
  ['unused', 'leftover', 'remaining', 'carry'],
  ['proof', 'photo', 'photos', 'evidence', 'serial'],
  ['test', 'testing', 'tested', 'trial'],
  ['warn', 'warning', 'notice', 'notify', 'inform', 'tell', 'alert', 'advise'],
  ['suspicious', 'fraud', 'scam', 'fake', 'pretend', 'phishing', 'genuine', 'legit', 'impostor'],
  ['verbal', 'verbally', 'phone', 'oral', 'spoken', 'call'],
  ['breach', 'break', 'violate', 'miss', 'missed', 'below'],
  ['early', 'earlier', 'sooner', 'ahead', 'advance'],
  ['complain', 'complaint', 'unhappy', 'wrong', 'error', 'mistake', 'incorrect'],
  ['budget', 'spending', 'afford'],
  ['partial', 'part', 'parts', 'split', 'batch', 'batches', 'instalment'],
  ['installment', 'instalment', 'plan'],
  ['cancel', 'terminate', 'stop'],
  ['maximum', 'cap', 'capped', 'most'],
  ['record', 'log', 'document', 'write'],
  ['ask', 'request', 'requested'],
  ['choose', 'decide', 'decision', 'decides', 'change'],
  ['executive', 'rep', 'salesperson'],
  ['permit', 'allow', 'may', 'approve'],
  ['cover', 'include', 'included'],
  ['duration', 'period', 'length', 'term'],
  ['competitive', 'vendor', 'against'],
  ['rail', 'train', 'trains'], ['plane', 'fly', 'flight'],
  ['growth', 'up', 'increase', 'grow', 'rise'],
  ['staffing', 'crew', 'team', 'staff'],
  ['location', 'site', 'address', 'place'],
  ['seawater', 'saltwater', 'marine', 'desalination', 'salt'],
  ['deadline', 'limit', 'within', 'latest'],
  ['obligation', 'binding', 'must', 'required'],
  ['handover', 'handoff', 'transition'],
  ['reference', 'testimonial', 'referral', 'recommend'],
  ['reserve', 'reserved', 'allocate', 'allocating', 'assign']
];

// Ways of saying the same thing that take more than one word, rewritten to the words records use.
const PHRASES = [
  [/\bq([1-4])\b/gi, (_, n) => ['first', 'second', 'third', 'fourth'][n - 1] + ' quarter'], [/\b(sea|salt) water\b/gi, 'seawater'], [/\bceo\b/gi, 'chief executive'], [/\bcfo\b/gi, 'finance director'],
  [/\bpto\b|\btime off\b|\bdays off\b/gi, 'annual leave'], [/\bsign(s|ed)? off\b/gi, 'approve'], [/\b(tak(e|es|ing)|took) over\b/gi, 'replaces'], [/\bend of (the |this )?year\b/gi, 'year end'], [/\bhow much (do|does|did) (.+?) (make|get paid|take home)\b/gi, 'how much $1 $2 earn'], [/\b(sales ?(people|persons?|man|men|reps?))\b/gi, 'account executives'], [/\b(what|who|when|where|how|that|it|there)['’]s\b/gi, '$1 is'], [/\b(leave us|churn(ing)?|lose (a |any )?customers?|stop buying)\b/gi, 'plan renewal ending'], [/\bget back from\b/gi, 'receive as credit from'], [/\b(lead|turnaround) times?\b/gi, 'delivery time in days'], [/\bhow (far|low) can (i|we) go\b/gi, 'how much discount can $2 offer'], [/\bdebtors?\b/gi, 'customer who owes us'], [/\blast day\b/gi, 'departure'], [/\bhow (did|are) we (do|doing|perform)\b/gi, 'what were our results'], [/\bget rid of\b/gi, 'remove'],
  [/\bmoney back\b/gi, 'credit'], [/\bheads up\b/gi, 'notice'], [/\bgross profit\b/gi, 'gross margin'], [/\bprofit margin\b/gi, 'gross margin'], [/\bworking capital\b/gi, 'cash'], [/\bpo number\b/gi, 'purchase order number'], [/\bpenalt(y|ies)\b/gi, 'late charge']
];
export const plainWords = text => PHRASES.reduce((t, [re, to]) => t.replace(re, to), String(text));

const IRREGULAR = Object.fromEntries('won win,bought buy,sold sell,sent send,paid pay,told tell,said say,left leave,wrote write,written write,went go,gone go,gave give,given give,took take,taken take,got get,held hold,made make,built build,spent spend,met meet,ran run,kept keep,lost lose,fell fall,fallen fall,rose rise,grew grow,chose choose,chosen choose,broke break,broken break,began begin,came come,found find,shown show,spoke speak,spoken speak,heard hear,felt feel,knew know,meant mean,brought bring,thought think,dealt deal,people person,men man,women woman'.split(',').map(p => p.split(' ')));

export function stem(word) {
  const w = IRREGULAR[word] || word;
  if (/\d/.test(w) || w.length < 4) return w;
  for (const [suffix, keep] of [['ies', 'y'], ['ing', ''], ['ed', ''], ['es', ''], ['s', ''], ['e', '']]) {
    if (w.endsWith(suffix) && w.length - suffix.length >= 3 && !w.endsWith('ss')) {
      const root = w.slice(0, -suffix.length) + keep;
      return /^(ing|ed)$/.test(suffix) && /([bdgmnprt])\1$/.test(root) ? root.slice(0, -1) : root;   // shipped, stopped, planning
    }
  }
  return w;
}

const RELATED = new Map();
for (const g of GROUPS) for (const w of g) RELATED.set(stem(w), [...new Set([...(RELATED.get(stem(w)) || []), ...g.map(stem)])]);

export const related = term => RELATED.get(term) || [];

const KIND_OF = { inv: ['invoic'], po: ['purchas', 'order'], so: ['order'] };   // "INV-3251" is also found by "invoice"

export function tokens(text) {
  const words = plainWords(text).toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) || [];
  const out = [];
  for (const w of words) {
    if (STOP.has(w)) continue;
    out.push(stem(w));
    const kind = KIND_OF[w.split('-')[0]];
    if (kind && /^[a-z]+-\d+$/.test(w)) out.push(...kind);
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
