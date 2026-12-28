// Works out which names in different systems mean the same company.
const LEGAL = new Set('ltd limited llc inc plc gmbh as sa ag corp co company'.split(' '));

export const nameTokens = name =>
  String(name).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(t => t && !LEGAL.has(t));

// 1 means every word matches. "UTIL" matches "utilities" because it is a prefix of three letters or more.
export function nameScore(a, b) {
  const x = nameTokens(a), y = nameTokens(b);
  if (!x.length || !y.length || x[0] !== y[0]) return 0;
  let hits = 0;
  for (const t of x) if (y.some(u => u === t || (Math.min(t.length, u.length) >= 3 && (u.startsWith(t) || t.startsWith(u))))) hits++;
  return hits / Math.max(x.length, y.length);
}

export function resolveCompanies({ accounts, suppliers, erpNames }) {
  const companies = [
    ...accounts.map(a => ({ id: a.id, name: a.name, kind: 'customer', domain: a.domain, aliases: [{ system: 'CRM', name: a.name }] })),
    ...suppliers.map(s => ({ id: s.id, name: titleCase(s.name), kind: 'supplier', domain: s.email_domain, aliases: [{ system: 'ERP', name: s.name }] }))
  ];
  for (const name of new Set(erpNames)) {
    const best = companies.map(c => ({ c, score: Math.max(...c.aliases.map(a => nameScore(a.name, name))) })).sort((a, b) => b.score - a.score)[0];
    if (best && best.score >= 0.6) {
      if (!best.c.aliases.some(a => a.name === name)) best.c.aliases.push({ system: 'ERP', name });
    } else {
      companies.push({ id: 'ERP:' + name, name: titleCase(name), kind: 'customer', domain: '', aliases: [{ system: 'ERP', name }] });
    }
  }
  return companies;
}

const titleCase = s => nameTokens(s).map(w => w[0].toUpperCase() + w.slice(1)).join(' ');

// Companies mentioned in free text. The first word of a name is enough ("Castellan").
export function companiesIn(text, companies) {
  const words = new Set(nameTokens(text));
  return companies.filter(c => words.has(nameTokens(c.name)[0]) || (c.domain && String(text).toLowerCase().includes('@' + c.domain)));
}

export const idsIn = text => [...new Set(String(text).toUpperCase().match(/\b(?:SO|PO|INV|D|EM|DOC|ACC|V)-\d{2,}\b|\b(?:KX|MV|SK|MG)-\d{2,}\b/g) || [])];
