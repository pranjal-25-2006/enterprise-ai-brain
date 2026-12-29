// Writes an answer without any AI model. It works out what kind of question was asked, reads the facts from the
// records, and otherwise quotes the sentences that answer it. It says so when nothing does.
import { prettyDate } from './dates.js';
import { usd } from './normalise.js';
import { tokens } from './text.js';
import { facts } from './facts.js';
import { passages, rangeRule } from './passages.js';

const c = (...ids) => ids.flat().filter(Boolean).map(id => `[[${typeof id === 'string' ? id : id.id}]]`).join('');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const first = s => s[0].toUpperCase() + s.slice(1);
const finding = s => `${s.title}. ${s.detail} ${c(s.evidence)}`;

export function compose(brain, user, question, evidence) {
  const q = question.toLowerCase(), asks = re => re.test(q);
  const list = (type, company) => brain.list(user, type).rows.filter(r => !company || r.companies.includes(company.id));
  const companies = brain.companiesIn(question), company = companies[0];
  const ids = new Set(evidence.records.filter(r => q.includes(r.id.toLowerCase())).map(r => r.id));
  const orderIds = [...ids].filter(id => /^(SO|PO)-/.test(id));
  const signals = evidence.signals;
  const byId = list('product').filter(p => q.includes(p.id.toLowerCase()));
  // "the seal kit for the KX-400" means the kit, not the pump
  const partOf = /\b(seals?|kits?|magnets?)\b/.test(q) && !/\b(pumps?|use[sd]?)\b/.test(q) ? list('product').filter(p => byId.some(b => b.fields.uses_component === p.id)) : [];
  const products = partOf.length ? partOf : byId.length ? byId : /\bseals? kits?\b/.test(q) && !/\bcorvane\b/.test(q) ? list('product').filter(p => /seal kit/i.test(p.title)) : list('product').filter(p => tokens(p.title).filter(t => !/\d/.test(t) && !/^(pump|kit|set|seal|duty)$/.test(t)).some(t => tokens(q).includes(t)));
  const answer = (lead, bullets = [], next) => [lead, bullets.length ? bullets.map(b => '- ' + b).join('\n') : '', next ? `**Next step:** ${next}` : ''].filter(Boolean).join('\n\n');
  const about = kind => signals.find(s => s.kind === kind && (!company || s.companies.includes(company.id)));

  // What needs attention
  if (!company && !ids.size && signals.length > 3) {
    const top = signals.slice().sort((a, b) => b.amount - a.amount).slice(0, 5);
    return answer(`${signals.length} things need attention. These are the largest by value.`, top.map(s => `**${s.title}.** ${s.action} ${c(s.evidence)}`));
  }

  const direct = facts(brain, user, question, products);
  if (direct) return direct;

  // Dates and progress of orders
  const orders = [...list('sales_order'), ...list('purchase_order')].filter(o => ids.has(o.id) || (company && o.companies.includes(company.id)) || (!company && !orderIds.length && products.some(p => p.id === o.fields.sku)));
  const progress = asks(/^(and |so )?(when|will|is|are|has|have|did|do|does|can|where|what('s| is| are)? (the )?(status|happening|going on|eta))\b|\b(status|eta)\b/) && !asks(/\b(charge[ds]?|cost|invoices?|pay|paid|warranty|cover(ed)?|shut\w*|bank|quotes?|corvane|if|(do|should|must) (we|i))\b/);
  if (progress && orders.length && !asks(/\b(contract|agreement|terms|policy|penalty|why|can we|may we|allowed)\b/) && (asks(/\b(arrive|arriving|deliver\w*|ship\w*|status|on time|late|delay\w*|due|expected|expecting|promised|orders?)\b/) || (asks(/\bwhen\b/) && orderIds.length) || (asks(/\bwhen\b/) && asks(/\b(pumps?|kits?|parts?|goods)\b/)))) {
    const related = brain.signalsFor(user).filter(s => /^(po-date|shortage|promise):/.test(s.id) && s.evidence.some(id => orders.some(o => o.id === id)) && (!company || s.companies.includes(company.id)))
      .sort((a, b) => !company && a.id.startsWith('po-date') !== b.id.startsWith('po-date') ? (a.id.startsWith('po-date') ? -1 : 1) : 0);
    const facts = orders.map(o => `${o.id}: ${o.fields.qty} x ${o.fields.sku}, ${o.type === 'sales_order' ? 'promised for' : 'expected on'} ${prettyDate(o.fields.promised_date || o.fields.expected_date)}, ${o.fields.status.toLowerCase()} ${c(o)}`);
    if (related.length) return answer(finding(related[0]), [...related.slice(1).map(finding), ...facts, ...(related[0].kind === 'Late order' ? options() : []), ...quotes(1, r => r.type === 'email' && r.companies.includes(company?.id))], related[0].action);
    return answer(orders.length === 1 ? `${first(orders[0].title)} is ${orders[0].fields.status.toLowerCase()}, ${orders[0].type === 'sales_order' ? 'promised for' : 'expected on'} ${prettyDate(orders[0].fields.promised_date || orders[0].fields.expected_date)}. Nothing you can read shows a problem with it. ${c(orders[0])}` : `${plural(orders.length, 'order')} match. Nothing you can read shows a problem with them.`, orders.length > 1 ? facts : []);
  }

  // A rule with a figure in it, such as "above 20%"
  const rule = !asks(/^(did|has|have|was|were)\b/) && asks(/\b(can|may|could|allowed|approv\w*|need|who|okay|ok|permission|sign)\b/) && rangeRule(brain, user, question);
  if (rule) return answer(`${rule.text} ${c(rule.r)}`, [rule.r.text.includes(rule.text) && rule.r.text !== rule.text && `The whole rule: ${rule.r.text.replace(/\s+/g, ' ')} ${c(rule.r)}`].filter(Boolean));

  // "Tell me about them" gets the whole picture, then what is wrong
  if (companies.length === 1 && asks(/\b(summar\w+|overview|tell me about|know about|brief me|background|who (is|are)|catch me up|rundown|everything)\b/) && brain.weigh(user, question).asked.filter(t => !/^(summar|summari|overview|brief|background|catch|rundown|everyth|know)/.test(t)).length === 0) {
    const s = summary(company), mine = signals.filter(x => x.companies.includes(company.id));
    if (s.known) return answer(s.lead, [...s.lines, ...mine.map(finding)], mine[0]?.action);
  }

  // Two companies side by side
  if (companies.length > 1 && asks(/\b(compare|comparison|versus|vs|difference|both)\b/)) return answer(`Here are ${companies.map(x => x.name).join(' and ')} side by side.`, companies.flatMap(x => { const s = summary(x); return [s.lead, ...s.lines.map(l => `${x.name}, ${l[0].toLowerCase()}${l.slice(1)}`)]; }));

  // "Is this email real?" and "anything suspicious?"
  const fraud = asks(/\b(suspicious|fraud\w*|scams?|fake|phishing|legit\w*|genuine|real|safe to pay|trust)\b/) && brain.signalsFor(user).find(s => s.kind === 'Possible fraud' && (!company || s.companies.includes(company.id)));
  if (fraud) return answer(finding(fraud), [], fraud.action);

  // Another source for a part
  if (asks(/\b(backup|back-up|alternatives?|second source|instead of|cheaper|(an)?other (supplier|source|vendor|option)|different (supplier|source|vendor)|elsewhere|plan b)\b/) && options().length && companies.every(x => x.kind === 'supplier')) return answer(options()[0], options().slice(1));

  // The sentence that answers the question. "Can we" and "should we" weigh a finding about that company first.
  const own = signals.filter(s => company ? s.companies.includes(company.id) : true);
  const spoken = passages(brain, user, question, evidence), hit = spoken[0], asked = brain.weigh(user, question).asked;
  const advice = own.length && company && asks(/\bdo about\b|\bto do\b|\bnext steps?\b/);
  const deciding = advice || own.length && (company || ids.size) && (asks(/\b(can|should|could|shall) (we|i)\b/) ? !(['document', 'email'].includes(hit?.r?.type) && hit.about && hit.own >= 0.5) : asks(/^(will|is|are|what is (happening|going on))\b/) && asked.length < 2);
  const sure = hit && !deciding && hit.fits && ((hit.own >= 0.3 && hit.whole >= 0.5 && hit.score >= 0.62) || (hit.about && hit.whole >= 0.75 && hit.score >= 0.62) || (hit.own >= 0.2 && hit.whole >= 0.7 && hit.score >= 0.48) || (hit.i !== undefined && /\b(how|when)\b/.test(q) && hit.whole >= 0.8 && hit.score >= 0.5) || (hit.author && hit.score >= 0.55) || (hit.about && hit.why && hit.score >= 0.3) || (hit.reason && hit.score >= 0.4) || (hit.r?.fields.status === 'superseded' && hit.whole >= 0.4));
  if (sure) {
    const say = x => x.signal ? finding(x.signal) : speak(x.r, (x.own < 0.3 && x.i > 0 ? x.lines[x.i - 1] + ' ' : '') + x.text + follow(x));
    const more = [], used = new Set([hit.r?.id || hit.signal.id]);
    for (const x of spoken) { const key = x.r?.id || x.signal.id; if (more.length < 2 && !used.has(key) && x.fits && x.score >= hit.score * 0.8 && x.own >= 0.3) { used.add(key); more.push(say(x)); } }
    const s = hit.signal || signals.find(x => (company ? x.companies.includes(company.id) : hit.r && x.evidence.includes(hit.r.id)) && !used.has(x.id));
    return answer(say(hit), [...more, !hit.signal && s && finding(s)].filter(Boolean), s?.action);
  }

  // Money questions from someone who can't read invoices
  if (asks(/\b(owe[ds]?|invoices?|overdue|unpaid|past due)\b/) && !list('invoice').length) return answer(user.sources && !user.sources.includes('erp') ? 'Invoices are in the ERP, which you left out of this question. Add it and ask again.' : "I can't see any invoices with your access, so I can't tell you what is owed or paid. The finance team can.");

  // Totals
  if (evidence.totals.length) {
    const t = evidence.totals[0], rows = t.ids.map(id => brain.record(user, id)).sort((a, b) => b.fields.amount - a.fields.amount);
    const line = r => r.type === 'deal' ? `${r.title}: ${usd(r.fields.amount)}, ${r.fields.stage.toLowerCase()}, closing ${prettyDate(r.fields.close_date)} ${c(r)}`
      : r.type === 'invoice' ? `${r.title.replace('Invoice to ', '')}: ${usd(r.fields.amount)}, due ${prettyDate(r.fields.due_date)} ${c(r)}`
      : `${r.title.replace('Sales order for ', '')}: ${usd(r.fields.amount)}, promised ${prettyDate(r.fields.promised_date)}, ${r.fields.status.toLowerCase()} ${c(r)}`;
    const lead = asks(/\b(biggest|largest|most|top)\b/) ? `The largest is ${rows[0].title}, at ${usd(rows[0].fields.amount)}. ${c(rows[0])} ${t.text}` : t.text;
    const hold = about('Credit hold');
    return answer(lead, rows.map(line), hold && t.text.startsWith('Overdue') ? hold.action : '');
  }

  // Stock
  if (asks(/\b(stock|inventory|on hand|reorder|in store|warehouse|running (low|out)|low on|enough|left)\b/) || (products.length && asks(/\bhow many\b/) && !company)) {
    const all = list('product'), low = all.filter(p => p.fields.on_hand < p.fields.reorder_point), rows = products.length ? products : low.length ? low : all;
    const lines = rows.map(p => {
      const f = p.fields, po = list('purchase_order').filter(o => o.fields.sku === p.id && o.fields.status === 'Open');
      const late = po.map(o => brain.signalsFor(user).find(s => s.id === 'po-date:' + o.id)).find(Boolean);
      return `${p.id}, ${p.title.toLowerCase().replace(p.id.toLowerCase() + ' ', '').replace(/\b(kx|mv)-/g, x => x.toUpperCase())}: ${f.on_hand} in stock, reorder point ${f.reorder_point}${f.on_hand < f.reorder_point ? ' (low)' : ''} ${c(p)}` +
        po.map(o => `. ${o.fields.qty} more on order for ${prettyDate(o.fields.expected_date)} ${c(o)}`).join('') + (late ? `. ${late.title} ${c(late.evidence[1])}` : '');
    });
    const p = products[0];
    return answer(products.length === 1 ? `We have ${p.fields.on_hand} in stock, ${p.fields.on_hand < p.fields.reorder_point ? 'below' : 'above'} the reorder point of ${p.fields.reorder_point}.` : products.length ? 'Here is the stock for each.' : low.length ? `${plural(low.length, 'item')} ${low.length === 1 ? 'is' : 'are'} below the reorder point.` : 'Nothing is below its reorder point.', lines);
  }

  // People and phone numbers
  if (company && asks(/\b(contact|phone|call|who (is|do|does|should|owns|manages|runs|looks)|owner|account manager)\b/) && !asks(/\bbank|payment\b/)) {
    const r = brain.record(user, company.id);
    if (r?.type === 'account') return answer(`The contact at ${r.title} is ${r.fields.contact}. ${r.fields.owner} looks after the account. ${c(r)}`);
    if (r) {
      const mail = list('email', company).find(m => m.fields.from.includes('@' + company.domain));
      if (mail && asks(/\bwho\b/)) return answer(`${mail.fields.from.replace(/ <.*/, '')} wrote to us from ${r.title} on ${prettyDate(mail.date)}. ${c(mail)}`, [`The phone number on file is ${r.fields.contact_phone} ${c(r)}`]);
      return answer(`The phone number on file for ${r.title} is ${r.fields.contact_phone}. ${c(r)}`, mail ? [`Last email came from ${mail.fields.from.replace(/ <.*/, '')} on ${prettyDate(mail.date)} ${c(mail)}`] : []);
    }
  }

  // Prices
  if (asks(/\b(price|cost|charge for|how much (is|are|does))\b/) && products.length && !signals.length) {
    const deal = list('document').filter(d => d.fields.price_sku && products.some(p => p.id === d.fields.price_sku) && (!company || d.companies.includes(company.id)) && d.title.includes('Fixed price'));
    return answer(products.map(p => `The list price of ${p.id} is ${usd(p.fields.list_price)}. ${c(p)}`).join(' '), deal.map(d => `${d.fields.price_customer} pays a fixed ${usd(d.fields.price_unit)} ${c(d)}`));
  }

  const close = spoken.filter((x, i) => x.r && ((x.whole >= 0.4 && x.score >= 0.4) || (x.about && x.fits && x.own >= 0.25 && x.score >= 0.4)) && spoken.findIndex(y => y.r === x.r) === i).slice(0, 2);
  const quoteClose = () => answer("I'm not sure this answers it, but it is the closest thing I can find.", close.map(x => speak(x.r, x.text + follow(x))));
  // Findings answer most "can we", "should we" and "what is going on" questions
  const cover = brain.matcher(question), generic = asks(/\b(happen\w*|going on|status|update|summary|overview|how is|how are|news|latest|problems?|issues?|wrong|should|can we)\b/);
  const fits = generic || advice || Math.max(...own.map(s => cover([s.title, s.detail, s.action, ...s.evidence.map(id => brain.record(user, id).text)].join(' ')))) >= 0.5;
  if (!fits && close.length && close[0].about) return quoteClose();
  if (!fits) own.sort((a, b) => cover(`${b.kind} ${b.title} ${b.detail}`) - cover(`${a.kind} ${a.title} ${a.detail}`));
  if (own.length) return answer((fits ? '' : "I can't find a direct answer. This is the closest thing I can see. ") + finding(own[0]), [...own.slice(1).map(finding), ...(own[0].kind === 'Late order' ? options() : []), ...quotes(2, r => (r.type === 'email' && own[0].evidence.includes(r.id)) || (company && ['email', 'document'].includes(r.type) && r.companies.includes(company.id) && !own.some(s => s.evidence.includes(r.id) && r.type === 'document')), 0.1)], own[0].action);

  if (company && close.length && close[0].about && !asks(/\b(happen\w*|going on|status|update|about|news|latest|renew\w*|supply|supplies)\b/)) return quoteClose();

  // Company summary
  if (company && (asks(/\b(happen\w*|going on|status|update|about|summary|overview|how is|how are|news|latest|renew\w*|supply|supplies)\b/) || !(hit?.whole >= 0.5))) {
    const s = summary(company);
    if (s.known) return answer(s.lead, s.lines);
  }
  if (close.length) return quoteClose();

  const near = evidence.records.slice(0, 3);
  return answer("I can't find a record you can read that answers this. It may not be in the four systems, or it may be outside your access.", near.length ? [`The closest records are ${near.map(r => `${r.title} ${c(r)}`).join(', ')}`] : []);

  // The next sentence usually carries the condition.
  function follow({ lines, i }) { return lines[i + 1] && !/^\w+( \w+)?$/.test(lines[i + 1]) ? ' ' + lines[i + 1] : ''; }

  // What the records hold about one company.
  function summary(x) {
    const acc = brain.record(user, x.id), deals = list('deal', x), inv = list('invoice', x), mail = list('email', x).sort((a, b) => b.date.localeCompare(a.date))[0], so = list('sales_order', x), po = list('purchase_order', x);
    const open = deals.filter(d => !['Won', 'Lost'].includes(d.fields.stage));
    const lines = [
      open.length && `Open deals: ${open.map(d => `${d.title}, ${usd(d.fields.amount)}, ${d.fields.stage.toLowerCase()} ${c(d)}`).join('; ')}`,
      so.length && `Orders: ${so.map(o => `${o.id}, ${o.fields.qty} x ${o.fields.sku}, ${o.fields.status.toLowerCase()} ${c(o)}`).join('; ')}`,
      po.length && `On order from them: ${po.map(o => `${o.id}, ${o.fields.qty} x ${o.fields.sku}, ${o.fields.status.toLowerCase()} ${c(o)}`).join('; ')}`,
      inv.length && `Invoices: ${inv.map(i => `${usd(i.fields.amount)}, ${i.fields.status.toLowerCase()}, due ${prettyDate(i.fields.due_date)} ${c(i)}`).join('; ')}`,
      acc?.fields.service_value && `Service plan: ${acc.fields.service_plan}, ${usd(acc.fields.service_value)} a year, renews ${prettyDate(acc.fields.renewal_date)} ${c(acc)}`,
      mail && `Latest email: "${mail.title}" on ${prettyDate(mail.date)} ${c(mail)}`
    ].filter(Boolean);
    return { known: Boolean(acc || lines.length), lead: `${x.name}${acc?.fields.note ? `: ${acc.fields.note}` : ' has these records.'} ${acc ? c(acc) : ''}`.trim(), lines };
  }

  // The best sentences from the records, each with who said it.
  function quotes(limit, keep = () => true, floor = 0.3) {
    const cover = brain.matcher(question), rows = [], flagged = new Set(brain.signals.filter(x => x.kind === 'Possible fraud').map(x => x.evidence[0]));   // the warning stands in for these
    for (const r of evidence.records.filter(x => keep(x) && !flagged.has(x.id))) {
      if (!['email', 'document', 'account', 'deal'].includes(r.type) || r.fields.status === 'superseded') continue;
      if (company && !(r.type === 'document' && !r.companies.length) && !companies.some(x => r.companies.includes(x.id))) continue;
      const body = r.type === 'email' ? r.text.split('\n\n').slice(1).join('\n') : r.fields.note || r.text;
      const lines = body.split(/\n+|(?<=[.?!])\s+(?=[A-Z0-9$])/).map(s => s.trim()).filter(s => s.split(/\s+/).length > 3);
      lines.forEach((text, i) => rows.push({ r, i, lines, text, score: cover(`${r.title} ${text}`) * 0.6 + cover(text) * 0.4 }));
    }
    rows.sort((a, b) => b.score - a.score);
    const out = [], used = new Set();
    for (const { r, i, lines, text, score } of rows) {
      if (out.length >= limit || score < Math.max(floor, rows[0].score * 0.75)) break;
      if (used.has(r.id)) continue;
      used.add(r.id);
      const more = lines[i + 1] && !/^\w+( \w+)?$/.test(lines[i + 1]) ? ' ' + lines[i + 1] : '';   // the next sentence usually carries the condition
      out.push(speak(r, `${text}${more}`));
    }
    out.best = rows[0]?.score || 0;
    return out;
  }

  // Emails are quoted with their author. A short section of a document is given whole, so no condition is lost.
  function speak(r, said) {
    if (r.type === 'email') return `${r.fields.from.replace(/ <.*/, '')} wrote on ${prettyDate(r.date)}: "${said}" ${c(r)}`;
    if (r.fields.status === 'superseded') return `The old rule, which has been replaced: ${r.text.replace(/\s+/g, ' ')} ${c(r)}`;
    const from = r.type === 'document' && /^(It|They|Those|These|This)\b/.test(r.text) ? `${r.title}. ` : '';
    return `${from}${r.type === 'document' && r.text.split(/\s+/).length <= 55 ? r.text.replace(/\s+/g, ' ') : said} ${c(r)}`;
  }

  // What people wrote about replacing a part that this question touches.
  function options() {
    const parts = new Set(evidence.records.filter(r => r.type === 'product').map(r => r.id));
    return evidence.records.filter(r => ['email', 'document'].includes(r.type) && r.refs.some(id => parts.has(id)) && /\breplac/i.test(r.text))
      .map(r => speak(r, r.text.split('\n\n').slice(1).filter(p => p.split(/\s+/).length > 3).join(' ')));
  }
}
