// The knowledge layer: index, permissions, search, company view. Every public method takes the user and filters first.
import { Bm25, plainWords, queryTerms, related, tokens } from './text.js';
import { normalise, usd } from './normalise.js';
import { companiesIn, idsIn, nameTokens } from './entities.js';
import { findSignals } from './signals.js';

// user.sources, when set, narrows one question to the chosen systems. Every read goes through here, so nothing else has to know.
export const canRead = (user, record) => (!user.sources || user.sources.includes(record.source)) && (record.groups.includes('all') || record.groups.some(g => user.groups.includes(g)));

// Edits between two words, where swapping two neighbours counts as one.
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}
// Everyday words one letter away from a word in the records.
// Words that say nothing about the subject of a question.
const NOISE = new Set(tokens('act would report reported condition conditions going really happen happens know thing things need needs get got much many long there please kestrel company must say says said let want wants actually exactly exact currently right now day time date soon quick quickly fast when wrote write go take make come after before over with until up down out while still yet ever anyone someone people person reach has hasn have haven don does doesn didn isn aren wasn weren couldn shouldn one'));
const COMMON = new Set('weather whether better letter matter person parent recent decent winter summer nothing anything should spending sending lending billing filling selling telling calling rating dating charge change chance channel'.split(' '));

export function createBrain(raw) {
  const { asOf } = raw.company;
  const { companies, records } = normalise(raw);
  const byId = new Map(records.map(r => [r.id, r]));
  const index = new Bm25();
  for (const r of records) index.add(r.id, `${r.id} ${r.title}`, r.text);
  const signals = findSignals({ records, companies, asOf });
  const signalIndex = new Bm25();
  for (const s of signals) signalIndex.add(s.id, `${s.kind} ${s.title}`, `${s.detail} ${s.action}`);

  const visible = user => records.filter(r => canRead(user, r));
  // A finding is shown only if the user may read every record behind it, because its text quotes them.
  const signalsFor = user => signals.filter(s => s.evidence.every(id => canRead(user, byId.get(id))))
    .map(s => ({ ...s, evidence: [...s.evidence, ...s.related.filter(id => canRead(user, byId.get(id)))], related: undefined }));

  function search(user, query, { source, limit = 10 } = {}) {
    const terms = queryTerms(query);
    const named = new Set(companiesIn(query, companies).map(c => c.id));
    const ids = new Set(idsIn(query));
    const wantsOld = /\b(old|previous|superseded|version 2|v2)\b/i.test(query);
    const hits = [];
    for (const r of visible(user)) {
      if (source && r.source !== source) continue;
      const base = index.score(terms, r.id);
      let score = base;
      if (r.companies.some(c => named.has(c))) score += 3;
      if (ids.has(r.id) || ids.has(r.fields.document)) score += 12;
      else if (r.refs.some(x => ids.has(x))) score += 4;
      if (r.fields.status === 'superseded' && !wantsOld) score *= 0.35;
      if (score > 0.8) hits.push({ record: r, score });
    }
    return hits.sort((a, b) => b.score - a.score || a.record.id.localeCompare(b.record.id)).slice(0, limit);
  }

  // Evidence for a question: matching findings with their proof, then search hits, then records those hits point to.
  function gather(user, question, { limit = 16 } = {}) {
    const named = new Set(companiesIn(question, companies).map(c => c.id));
    const ids = idsIn(question);
    const broad = /\b(attention|risks?|problems?|urgent|priorit\w+|worry|focus|this week|today|going wrong)\b/i.test(question) && !named.size && !ids.length;
    const terms = queryTerms(question);
    const found = signalsFor(user).map(s => ({
      s, score: signalIndex.score(terms, s.id) + (s.companies.some(c => named.has(c)) ? 3 : 0) + (s.evidence.some(e => ids.includes(e)) ? 5 : 0) + (broad ? 20 : 0)
    })).filter(x => x.score > 4 && (!named.size || x.s.companies.some(c => named.has(c)) || x.s.evidence.some(e => ids.includes(e) || byId.get(e).companies.some(c => named.has(c))))).sort((a, b) => b.score - a.score).slice(0, broad ? 20 : 3).map(x => x.s);

    const picked = new Map();
    const take = r => { if (r && canRead(user, r) && !picked.has(r.id) && picked.size < (broad ? 30 : limit + 6)) picked.set(r.id, r); };
    const hits = search(user, question, { limit });
    hits.slice(0, 5).forEach(h => take(h.record));
    for (const s of found) s.evidence.forEach(id => take(byId.get(id)));
    hits.forEach(h => { if (h.score > hits[0].score * 0.3) take(h.record); });
    hits.slice(0, 4).forEach(h => h.record.refs.forEach(id => take(byId.get(id))));
    // A question that touches a part also needs what people wrote about it, such as quotes, delays and test results.
    const parts = new Set([...picked.values()].filter(r => r.type === 'product').map(r => r.id));
    if (!broad) for (const r of visible(user)) if (['email', 'document'].includes(r.type) && r.refs.some(id => parts.has(id))) take(r);
    const totals = totalsFor(user, question);
    totals.forEach(t => t.ids.forEach(id => picked.set(id, byId.get(id))));
    return { signals: found, records: [...picked.values()], companies: [...named], totals };
  }

  // Sums are computed here, never left to the model.
  const TOTALS = [
    { when: /pipeline|open deals?|opportunit/i, type: 'deal', label: 'open deal', keep: r => !['Won', 'Lost'].includes(r.fields.stage) },
    { when: /\b(how many|which|what|list|total)\b.*\bdeals?\b.*\b(won|win)\b|\b(how many|which|list|total)\b.*\bwon\b.*\bdeals?\b/i, type: 'deal', label: 'won deal', keep: r => r.fields.stage === 'Won' },
    { when: /overdue|\bowe[ds]?\b|past due|late pay/i, type: 'invoice', label: 'overdue invoice', keep: r => r.fields.status === 'Unpaid' && r.fields.due_date < asOf },
    { when: /unpaid|outstanding|not (been |yet )*paid|n.t (been )?paid|open invoices/i, type: 'invoice', label: 'unpaid invoice', keep: r => r.fields.status === 'Unpaid' },
    { when: /open orders|order book|on order/i, type: 'sales_order', label: 'open sales order', keep: r => r.fields.status !== 'Shipped' }
  ];
  function totalsFor(user, question) {
    const named = companiesIn(question, companies).map(c => c.id);
    return TOTALS.filter(t => t.when.test(question)).map(t => {
      const rows = visible(user).filter(r => r.type === t.type && t.keep(r) && (!named.length || r.companies.some(c => named.includes(c))));
      const amount = rows.reduce((n, r) => n + r.fields.amount, 0);
      return { text: `${rows.length} ${t.label}${rows.length === 1 ? '' : 's'}, worth ${usd(amount)} in total.`, ids: rows.map(r => r.id) };
    }).filter(t => t.ids.length);
  }

  const LISTS = ['account', 'deal', 'supplier', 'product', 'sales_order', 'purchase_order', 'invoice', 'email', 'document'];
  function list(user, type, company) {
    if (!LISTS.includes(type)) throw new Error(`Unknown type. Use one of: ${LISTS.join(', ')}`);
    const only = company ? companiesIn(company, companies).map(c => c.id) : null;
    const rows = visible(user).filter(r => r.type === type && (!only || r.companies.some(c => only.includes(c))));
    const sum = rows.reduce((n, r) => n + Number(r.fields.amount || 0), 0);
    return { rows, count: rows.length, total_amount: sum || undefined };
  }

  function company(user, id) {
    const c = companies.find(x => x.id === id);
    if (!c) return null;
    const mine = visible(user).filter(r => r.companies.includes(id));
    if (!mine.length) return null;
    return { ...c, records: mine.sort((a, b) => b.date.localeCompare(a.date)), signals: signalsFor(user).filter(s => s.companies.includes(id)) };
  }

  const companyList = user => {
    const mine = visible(user), sig = signalsFor(user);
    return companies.map(c => {
      const own = mine.filter(r => r.companies.includes(c.id)), counts = {};
      for (const r of own) counts[r.source] = (counts[r.source] || 0) + 1;
      return { ...c, counts, total: own.length, signals: sig.filter(s => s.companies.includes(c.id)).length };
    }).filter(c => c.total).sort((a, b) => b.signals - a.signals || b.total - a.total);
  };

  // How well a sentence covers the question: 1 means every meaningful word is there, by meaning or by synonym.
  function matcher(question) {
    const names = new Set(companiesIn(question, companies).flatMap(c => tokens(c.name)));
    const asked = [...new Set(tokens(question))].filter(t => !names.has(t) && !/^(happen|know|thing|need|get|much|many|long|there|please)$/.test(t));
    const total = asked.reduce((n, t) => n + index.idf(t), 0);
    return text => {
      const has = new Set(tokens(text));
      return total ? asked.reduce((n, t) => n + (has.has(t) ? 1 : related(t).some(r => has.has(r)) ? 0.6 : 0) * index.idf(t), 0) / total : 0;
    };
  }

  // Contacts and people who wrote emails, as far as this person can read, plus the staff. Each with the company they work for.
  function peopleFor(user) {
    const out = new Map(raw.company.users.map(u => [u.name, { name: u.name, staff: true, title: u.title }]));
    for (const r of visible(user)) {
      if (r.type === 'account') { const name = r.fields.contact.split(',')[0]; out.set(name, { name, company: companies.find(c => c.id === r.companies[0]) }); }
      if (r.type === 'email') {
        const [, name, domain] = r.fields.from.match(/^(.*?) <.*@(.*)>/) || [], c = companies.find(x => x.domain === domain);
        if (name && c && !out.has(name) && /^[A-Z][a-z]+ [A-Z][a-z]+$/.test(name)) out.set(name, { name, company: c });
      }
    }
    return [...out.values()];
  }
  const peopleIn = (user, text) => {
    const words = new Set(nameTokens(String(text).replace(/['’]s\b/g, '')));
    return peopleFor(user).filter(p => p.name.toLowerCase().split(' ').some(w => words.has(w)));
  };

  // A different letter in an everyday word is left alone, because it is usually another word ("waiting", "writing").
  // Fixes a slip in a company's or person's name, or in a word the records use ("Castelan", "recieved").
  function spell(user, question) {
    const names = new Set([...companies.map(c => nameTokens(c.name)[0]), ...peopleFor(user).flatMap(p => p.name.toLowerCase().split(' '))]);
    const known = new Set(visible(user).flatMap(r => `${r.title} ${r.text}`.toLowerCase().match(/[a-z]+/g) || []));
    const stems = new Set([...known].flatMap(tokens));
    return plainWords(question).replace(/[A-Za-z]{5,}/g, word => {
      const w = word.toLowerCase();
      if (names.has(w) || known.has(w) || stems.has(tokens(w)[0]) || related(tokens(w)[0]).length) return word;
      const near = (list, max) => [...list].filter(k => k.length > 3 && k[0] === w[0] && Math.abs(k.length - w.length) <= max && distance(k, w) <= max).sort((a, b) => distance(a, w) - distance(b, w))[0];
      const name = near(names, w.length > 6 ? 2 : 1);
      return name ? name[0].toUpperCase() + name.slice(1) : (w.length > 5 && !COMMON.has(w) && near([...known].filter(k => k.length !== w.length || [...k].sort().join('') === [...w].sort().join('')), 1)) || word;
    });
  }

  // How much of a question some text covers, by word weight. Names count only when `names` is asked for.
  function weigh(user, question) {
    const skip = new Set([...companiesIn(question, companies).flatMap(c => tokens(c.name)), ...peopleIn(user, question).flatMap(p => tokens(p.name))]);
    const asked = [...new Set(tokens(String(question).replace(/n['’]t\b|['’](re|ve|ll|d|m|s)\b/g, '')))].filter(t => !skip.has(t) && t.length > 1 && !NOISE.has(t));
    const total = asked.reduce((n, t) => n + index.idf(t), 0);
    const cover = text => {
      const has = new Set(tokens(text));
      return total ? asked.reduce((n, t) => n + (has.has(t) ? 1 : related(t).some(x => has.has(x)) ? 0.75 : 0) * index.idf(t), 0) / total : 0;
    };
    return Object.assign(cover, { asked });
  }

  const record = (user, id) => { const r = byId.get(id); return r && canRead(user, r) ? r : null; };
  const counts = user => visible(user).reduce((m, r) => { const s = m[r.source] ||= {}; s[r.type] = (s[r.type] || 0) + 1; return m; }, {});

  return { asOf, companies, records, signals, search, gather, list, company, companyList, record, counts, signalsFor, matcher, weigh, peopleIn, spell, companiesIn: text => companiesIn(text, companies) };
}
