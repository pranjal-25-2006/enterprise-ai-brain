// Finds the sentence that answers a question, in documents, emails, notes and findings.
// A sentence scores for the words it shares with the question and for holding the kind of thing asked for: a date, an amount, a person, a reason.
import { idsIn } from './entities.js';
import { tokens } from './text.js';

const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';
const KINDS = [
  { ask: /\b(earn|salary|salaries|wages?|pay (band|range|scale))\b/i, has: /\$\s?\d/ },
  { ask: /\b(how long|how (quick|fast|soon)\w*|(delivery|response|reply) time)\b/i, has: /\b(\d+|one|two|three) (full )?(working )?(hours?|days?|weeks?|months?|years?)\b/i },
  { ask: /^(?!.*\b(what happens|what if)\b).*\b(when(?= (is|are|was|were|do|does|did|will|can|should|must|has|have|would)\b)|what (date|day|month|time)|by when|until when|how late can)\b/i, has: new RegExp(`\\b(${MONTHS})\\b|\\b\\d+ (working )?(days|hours|weeks|months)\\b|\\b(first|last) week\\b`) },
  { ask: /\b(how much|what (does|do|is|are|was|were|did) .*\b(costs?|price|charge|fee|pay|worth|margin|salary|percentage)|how expensive)\b/i, has: /[$€£]\s?\d|\d(\.\d+)?%/, or: /^(?!.*\b(costs?|price|charge|fee|pay|worth|money|cash|spend|owe)\b)/i },
  { ask: /\b(how many|what number|minimum|maximum|at least|at most)\b/i, has: /\d/ },
  { ask: /^\W*(and |so |but )?(who|whose|whom)\b|\bwho (can|has|is|does|decides|approves|should|will|takes)\b/i, has: /\b[A-Z][a-z]+ [A-Z][a-z]+\b|\b(director|executive|manager|head of|team|department)\b/ },
  { ask: /\b(why|how come|what (caused|is the reason|went wrong|is (holding|blocking|stopping|delaying))|reason)\b/i, has: /\b(because|due to|fault|faulty|wrong|stopped|missed|broke|failed|caused|depends|haven't|waiting)\b/i }
];
const OLD = /\b(old|previous|former|earlier|superseded|used to be|version [12]|v[12])\b/i;

export const sentences = body => body.split(/\n+|(?<=[.?!])\s+(?=[A-Z0-9$"])/).map(s => s.trim()).filter(s => s.split(/\s+/).length > 3);
export const bodyOf = r => r.type === 'email' ? r.text.split('\n\n').slice(1).join('\n') : ['account', 'deal'].includes(r.type) ? r.fields.note : r.text;

export function passages(brain, user, question, evidence) {
  const cover = brain.weigh(user, question.replace(OLD, ' ')), companies = brain.companiesIn(question), people = brain.peopleIn(user, question), kind = KINDS.find(k => k.ask.test(question)), wantsOld = OLD.test(question), ids = idsIn(question);
  if (!cover.asked.length) return [];
  // "How many employees": the number has to count employees.
  const [, counted] = question.toLowerCase().match(/\bhow many ((?:[\w-]+ ?){1,3})/) || [], units = counted ? tokens(counted) : [];
  const counts = text => { const w = text.toLowerCase().match(/[a-z0-9-]+/g) || []; return w.some((x, i) => /^(\d+|one|two|three|four|five|six|seven|eight|nine|ten|twelve|twenty)$/.test(x) && w.slice(i + 1, i + 4).some(y => tokens(y).some(t => units.includes(t)))); };
  const holds = text => units.length ? counts(text) : kind.has.test(text) || (kind.or?.test(question) && /\d/.test(text));
  const reason = kind === KINDS.at(-1) ? new Set(brain.signalsFor(user).filter(s => cover(`${s.kind} ${s.title} ${s.detail}`) >= 0.5).flatMap(s => s.evidence)) : new Set();
  const why = kind === KINDS.at(-1);
  const near = [...companies, ...people.map(p => p.company).filter(Boolean)].map(c => c.id);
  const pool = new Map([...evidence.records, ...brain.search(user, question, { limit: 40 }).map(h => h.record), ...(people.length ? brain.list(user, 'email').rows : [])].map(r => [r.id, r]));
  const rows = [];
  // A section is read with the rest of its document, which often names the subject.
  const fullText = new Map();
  for (const r of brain.list(user, 'document').rows) fullText.set(r.fields.document, `${fullText.get(r.fields.document) || ''} ${r.title} ${r.text}`);
  const rate = (text, around, title, base, full = '', extra = () => false) => {
    const own = cover(text), whole = Math.max(cover(`${title} ${around}`), full ? cover(full) * 0.85 : 0), fits = kind && !(why && /^If\b/.test(text)) && (holds(text) || extra(own));
    return { own, whole, fits: !kind || fits, score: own * 0.55 + whole * 0.45 + (kind ? (fits ? 0.22 : -0.12) : 0) + base };
  };
  for (const r of pool.values()) {
    if (!['email', 'document', 'account', 'deal'].includes(r.type)) continue;
    if (r.fields.status === 'superseded' && !wantsOld) continue;
    const about = near.length && r.companies.some(id => near.includes(id));
    if (near.length && !about && !(r.type === 'document' && !r.companies.length)) continue;
    const author = r.type === 'email' && people.some(p => r.fields.from.startsWith(p.name)), lines = sentences(bodyOf(r)), heading = ['document', 'email'].includes(r.type) ? cover(r.title.split(': ').at(-1)) * 0.2 : 0;
    const base = heading + (about ? 0.12 : near.length ? (people.length || why ? -0.35 : -0.2) : 0) + (author ? 0.12 : 0) + (wantsOld && r.fields.status === 'superseded' ? 0.4 : 0) + (reason.has(r.id) ? 0.2 : 0) + (ids.some(id => r.refs.includes(id)) ? 0.1 : 0) + (r.type === 'document' ? (near.length ? 0.02 : 0.08) : 0);
    lines.forEach((text, i) => rows.push({ r, i, lines, text, ...rate(text, lines.join(' '), r.title, base + (people.some(p => text.includes(p.name.split(' ')[0])) ? 0.05 : 0), fullText.get(r.fields.document), own => (why && own >= 0.6) || (r.type === 'email' && /\bwhen did\b/i.test(question) && own >= 0.3)), about, why: why && kind.has.test(text), author, reason: reason.has(r.id) }));
  }
  for (const s of brain.signalsFor(user)) {
    if (near.length && !s.companies.some(id => near.includes(id))) continue;
    sentences(`${s.title}. ${s.detail}`).forEach(text => rows.push({ signal: s, text, ...rate(text, s.detail, `${s.kind} ${s.title}`, near.length ? 0.05 : -0.05) }));
  }
  // An email flagged as possible fraud is never quoted as an answer. The warning about it is given instead.
  const flagged = new Map(brain.signals.filter(s => s.kind === 'Possible fraud').map(s => [s.evidence[0], brain.signalsFor(user).find(x => x.id === s.id)]));
  return rows.map(x => x.r && flagged.has(x.r.id) ? { ...x, r: undefined, signal: flagged.get(x.r.id) } : x).filter(x => x.r || x.signal).sort((a, b) => b.score - a.score);
}

// "Can I give 15%?" or "a trip of $2,000": the sentence whose range holds that figure.
export function rangeRule(brain, user, question) {
  const m = question.match(/\$\s?([\d,]+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s?(%|percent)/);
  if (!m) return null;
  const money = Boolean(m[1]), side = question.slice(0, m.index), n = Number((m[1] || m[2]).replaceAll(',', '')) + (/\b(over|above|more than|beyond|exceeding)\s*$/i.test(side) ? 0.01 : /\b(under|below|less than)\s*$/i.test(side) ? -0.01 : 0), cover = brain.weigh(user, question.replace(m[0], ' '));
  const num = money ? '\\$([\\d,.]*\\d)' : '([\\d.]+)%', value = s => Number(s.replaceAll(',', ''));
  const rows = [];
  for (const r of brain.list(user, 'document').rows.filter(d => d.fields.status !== 'superseded' && !d.companies.length)) for (const text of sentences(r.text)) {
    const between = text.match(new RegExp(`\\b[Ff]rom ${num} to ${num}`)), over = text.match(new RegExp(`\\b(?:[Aa]bove|[Oo]ver|[Mm]ore than) ${num}`)), under = text.match(new RegExp(`\\b(?:[Uu]p to|[Bb]elow|[Uu]nder|[Ll]ess than) ${num}`));
    const holds = between ? n > value(between[1]) && n <= value(between[2]) : over ? n > value(over[1]) : under ? n <= value(under[1]) : false;
    if (holds) rows.push({ r, text, score: cover(`${r.title} ${r.text}`) });
  }
  const best = rows.sort((a, b) => b.score - a.score)[0];
  return best && best.score >= 0.4 ? best : null;
}
