// Turns rows from each system into one record shape:
// { id, source, type, title, date, text, fields, companies[], refs[], groups[] }
import { resolveCompanies, companiesIn, idsIn, nameScore } from './entities.js';
import { prettyDate } from './dates.js';

// Who may read each kind of record. Documents carry their own list. "exec" can read everything except HR files.
const GROUPS = {
  account: ['all'], deal: ['sales', 'finance'], supplier: ['ops', 'finance'], product: ['all'],
  sales_order: ['all'], purchase_order: ['ops', 'finance'], invoice: ['finance'],
  mail: { sales: ['sales'], operations: ['ops'], finance: ['finance'], leadership: ['finance'] }
};

export const usd = n => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(Number(n)) ? 0 : 2, maximumFractionDigits: 2 });

export function normalise(raw) {
  const { crm, erp, mail, docs } = raw;
  const companies = resolveCompanies({
    accounts: crm.accounts, suppliers: erp.suppliers,
    erpNames: [...erp.sales_orders.map(r => r.customer), ...erp.invoices.map(r => r.customer)]
  });
  const byErpName = name => companies.map(c => ({ c, s: Math.max(...c.aliases.map(a => nameScore(a.name, name))) })).sort((a, b) => b.s - a.s)[0]?.c;
  const records = [];
  const add = r => {
    const groups = r.groups.includes('hr') ? r.groups : [...new Set([...r.groups, 'exec'])];
    const refs = [...new Set([...(r.refs || []), ...idsIn(r.text)])].filter(x => x !== r.id);
    records.push({ date: '', fields: {}, companies: [], ...r, groups, refs });
  };

  for (const a of crm.accounts) add({
    id: a.id, source: 'crm', type: 'account', title: a.name, date: a.last_activity, fields: a, companies: [a.id], groups: GROUPS.account,
    text: `${a.name}, ${a.segment} customer. Owner ${a.owner}. Contact ${a.contact}. Service plan ${a.service_plan}${a.service_value ? ` worth ${usd(a.service_value)} a year` : ''}${a.renewal_date ? `, renewal ${prettyDate(a.renewal_date)}` : ''}. Last activity ${prettyDate(a.last_activity)}. ${a.note}`
  });
  for (const d of crm.deals) {
    const c = companies.find(x => x.id === d.account);
    add({
      id: d.id, source: 'crm', type: 'deal', title: d.name, date: d.close_date, fields: { ...d, customer: c.name }, companies: [d.account], refs: d.erp_order ? [d.erp_order] : [], groups: GROUPS.deal,
      text: `Deal with ${c.name}. Stage ${d.stage}. Amount ${usd(d.amount)}. Discount ${d.discount_pct}%. Close date ${prettyDate(d.close_date)}. ERP sales order ${d.erp_order || 'none'}.${d.promised_delivery ? ` Delivery promised ${prettyDate(d.promised_delivery)}.` : ''} ${d.note}`
    });
  }
  for (const s of erp.suppliers) add({
    id: s.id, source: 'erp', type: 'supplier', title: companies.find(c => c.id === s.id).name, fields: s, companies: [s.id], groups: GROUPS.supplier,
    text: `Supplier ${s.name}. Email domain ${s.email_domain}. Supplies ${s.supplies.replaceAll(';', ', ') || 'nothing yet'}. Phone on file ${s.contact_phone}.`
  });
  for (const p of erp.inventory) add({
    id: p.sku, source: 'erp', type: 'product', title: p.description, fields: p, groups: GROUPS.product,
    text: `${p.sku} ${p.description}. Stock on hand ${p.on_hand}, reorder point ${p.reorder_point}.${p.list_price ? ` List price ${usd(p.list_price)}.` : ''}${p.uses_component ? ` Each unit uses one ${p.uses_component}.` : ''}`
  });
  for (const o of erp.sales_orders) {
    const c = byErpName(o.customer);
    add({
      id: o.id, source: 'erp', type: 'sales_order', title: `Sales order for ${c.name}`, date: o.promised_date, fields: { ...o, amount: o.qty * o.unit_price }, companies: [c.id], groups: GROUPS.sales_order,
      text: `Sales order ${o.id} for ${o.customer}: ${o.qty} x ${o.sku} at ${usd(o.unit_price)}, total ${usd(o.qty * o.unit_price)}. Promised date ${prettyDate(o.promised_date)}. Status ${o.status}.`
    });
  }
  for (const o of erp.purchase_orders) {
    const c = byErpName(o.supplier);
    add({
      id: o.id, source: 'erp', type: 'purchase_order', title: `Purchase order to ${c.name}`, date: o.expected_date, fields: { ...o, amount: o.qty * o.unit_cost }, companies: [c.id], groups: GROUPS.purchase_order,
      text: `Purchase order ${o.id} to ${o.supplier}: ${o.qty} x ${o.sku} at ${usd(o.unit_cost)}. Expected ${prettyDate(o.expected_date)}. Status ${o.status}.`
    });
  }
  for (const i of erp.invoices) {
    const c = byErpName(i.customer);
    add({
      id: i.id, source: 'erp', type: 'invoice', title: `Invoice to ${c.name}`, date: i.due_date, fields: i, companies: [c.id], refs: i.sales_order ? [i.sales_order] : [], groups: GROUPS.invoice,
      text: `Invoice ${i.id} to ${i.customer}: ${i.description}, ${i.qty} at ${usd(i.unit_price)}, total ${usd(i.amount)}. Due ${prettyDate(i.due_date)}. Status ${i.status}.`
    });
  }
  for (const m of mail) {
    const text = `From ${m.from}\nTo ${m.to}\n\n${m.body}`;
    add({
      id: m.id, source: 'mail', type: 'email', title: m.subject, date: m.date, fields: { from: m.from, to: m.to, mailbox: m.mailbox }, groups: GROUPS.mail[m.mailbox] || ['exec'],
      companies: companiesIn(`${m.from} ${m.subject} ${m.body}`, companies).map(c => c.id), text
    });
  }
  // Documents are split at their headings, so an answer can point at the exact section.
  for (const d of docs) {
    const { title, date, status, groups, ...rules } = d.meta;
    const list = groups.split(',').map(s => s.trim());
    const parts = d.body.split(/^## /m).map(s => s.trim()).filter(Boolean);
    parts.forEach((part, i) => {
      const [heading, ...rest] = part.split('\n');
      const lone = rest.length === 0;
      add({
        id: `${d.meta.id}.${i + 1}`, source: 'docs', type: 'document', title: lone ? title : `${title}: ${heading}`, date, groups: list,
        fields: { document: d.meta.id, status: status || 'current', ...rules, id: undefined },
        companies: companiesIn(`${title} ${part}`, companies).map(c => c.id), text: lone ? heading : rest.join('\n').trim()
      });
    });
  }
  return { companies, records };
}
