// The figures behind the dashboard. Everything is counted from records this person can read, so two people see two dashboards.
import { daysBetween } from './dates.js';

const STAGES = ['Not started', 'Qualification', 'Proposal', 'Negotiation'];
const sum = (rows, f = r => r.fields.amount) => rows.reduce((n, r) => n + Number(f(r) || 0), 0);

export function overview(brain, user, findings) {
  const all = type => brain.list(user, type).rows, name = r => brain.companies.find(c => c.id === r.companies[0])?.name || r.title;
  const open = findings.filter(f => !f.handled), counts = brain.counts(user);
  const has = (system, type) => Boolean(counts[system]?.[type]);
  const out = { asOf: brain.asOf, open: open.length };

  // Two findings can be about the same deal or order, so its value is counted once.
  const touched = new Map();
  for (const f of open) {
    const r = f.evidence.map(id => brain.record(user, id)).find(x => x && Number(x.fields.amount) === f.amount);
    if (f.amount) touched.set(r?.id || f.id, f.amount);
  }
  out.touched = [...touched.values()].reduce((a, b) => a + b, 0);

  const flagged = new Set(open.flatMap(f => f.evidence));
  out.flow = {};
  for (const type of ['account', 'deal', 'supplier', 'product', 'sales_order', 'purchase_order', 'invoice', 'email', 'document'])
    for (const r of all(type)) (out.flow[r.source] ||= []).push({ id: r.id, title: r.title, issue: flagged.has(r.id) });

  out.kinds = open.map(f => ({ id: f.id, kind: f.kind, title: f.title, amount: f.amount, severity: f.severity, systems: [...new Set(f.evidence.map(id => brain.record(user, id)?.source).filter(Boolean))] }))
    .sort((a, b) => b.amount - a.amount);

  if (has('crm', 'deal')) {
    const deals = all('deal'), live = deals.filter(d => !['Won', 'Lost'].includes(d.fields.stage));
    out.pipeline = { total: sum(live), count: live.length, stages: STAGES.map(stage => { const mine = live.filter(d => d.fields.stage === stage); return { stage, amount: sum(mine), deals: mine.map(d => ({ id: d.id, title: d.title, amount: d.fields.amount })) }; }) };
    const won = deals.filter(d => d.fields.stage === 'Won');
    out.won = { total: sum(won), count: won.length };
    const months = [...new Set(deals.map(d => d.date.slice(0, 7)))].sort(), list = [];
    for (let m = months[0]; m && m <= months.at(-1); m = next(m)) list.push(m);
    out.months = list.map(month => ({ month, won: sum(won.filter(d => d.date.startsWith(month))), open: sum(live.filter(d => d.date.startsWith(month))) }));
  }

  if (has('erp', 'sales_order')) {
    const orders = all('sales_order').filter(o => o.fields.status !== 'Shipped'), deals = has('crm', 'deal') ? all('deal') : [];
    out.orders = { total: sum(orders), count: orders.length };
    out.deliveries = orders.map(o => {
      const deal = deals.find(d => d.fields.erp_order === o.id), late = findings.find(f => f.id === 'shortage:' + o.id);
      return { id: o.id, company: name(o), what: `${o.fields.qty} x ${o.fields.sku}`, amount: o.fields.amount, told: deal?.fields.promised_delivery || '', plan: o.fields.promised_date, real: late?.ships || '' };
    });
    // Won deals that never became an order have a promise and no plan.
    for (const d of deals) if (d.fields.stage === 'Won' && !d.fields.erp_order && d.fields.promised_delivery) out.deliveries.push({ id: d.id, company: name(d), what: 'no order in the ERP', amount: d.fields.amount, told: d.fields.promised_delivery, plan: '', real: '' });
    const last = d => [d.told, d.plan, d.real].sort().at(-1);
    out.deliveries.sort((a, b) => last(a).localeCompare(last(b)));
  }

  if (has('erp', 'invoice')) {
    const unpaid = all('invoice').filter(i => i.fields.status === 'Unpaid').map(i => ({ id: i.id, company: name(i), amount: i.fields.amount, late: daysBetween(i.fields.due_date, brain.asOf) }));
    const band = (label, from, to) => { const rows = unpaid.filter(i => i.late > from && i.late <= to); return { label, late: from >= 0, amount: rows.reduce((n, i) => n + i.amount, 0), invoices: rows }; };
    out.unpaid = { total: unpaid.reduce((n, i) => n + i.amount, 0), count: unpaid.length, overdue: unpaid.filter(i => i.late > 0).reduce((n, i) => n + i.amount, 0), bands: [band('Not due yet', -Infinity, 0), band('1 to 30 days late', 0, 30), band('31 to 60 days late', 30, 60), band('Over 60 days late', 60, Infinity)] };
  }

  if (has('erp', 'product')) out.stock = all('product').map(p => ({
    id: p.id, title: p.title, stock: Number(p.fields.on_hand), reorder: Number(p.fields.reorder_point),
    coming: has('erp', 'purchase_order') ? all('purchase_order').filter(o => o.fields.sku === p.id && o.fields.status === 'Open').reduce((n, o) => n + Number(o.fields.qty), 0) : 0
  }));
  return out;
}
const next = m => { const [y, n] = m.split('-').map(Number); return n === 12 ? `${y + 1}-01` : `${y}-${String(n + 1).padStart(2, '0')}`; };

// Questions to offer: the person's own examples first, then tested questions that colleagues with the same access asked.
export function suggestions(user, people, examples, golden) {
  const fits = id => people.find(p => p.id === id)?.groups.every(g => user.groups.includes(g));
  return [...new Set([...examples.filter(x => x.user === user.id), ...examples.filter(x => fits(x.user)), ...golden.filter(x => fits(x.user))].map(x => x.question))].slice(0, 6);
}
export const SYSTEMS = ['crm', 'erp', 'mail', 'docs'];
export const TEAMS = ['sales', 'ops', 'finance', 'hr', 'exec'];

// A saved answer can be shared, but a colleague only sees it if they may read every record it rests on.
// The built-in engine cites everything it states. Claude may word things more freely, so there every record it read counts.
export const restsOn = meta => meta.mode === 'claude' ? meta.records.map(r => r.id) : meta.cited;
export const canSee = (brain, user, answer) => answer.user_id === user.id || (answer.shared && answer.read.length > 0 && answer.read.every(id => brain.record(user, id)));
// What each person's access covers, in records per system.
export const access = (brain, person) => { const n = brain.counts(person); return Object.fromEntries(SYSTEMS.map(s => [s, Object.values(n[s] || {}).reduce((a, b) => a + b, 0)])); };
