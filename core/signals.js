// Checks that only work when the systems are read together. Each rule returns findings with the records that prove them.
import { addWorkingDays, daysBetween, workingDaysBetween, datesIn, prettyDate } from './dates.js';
import { nameScore } from './entities.js';
import { usd } from './normalise.js';

export function findSignals({ records, companies, asOf }) {
  const of = type => records.filter(r => r.type === type);
  const get = id => records.find(r => r.id === id);
  const company = id => companies.find(c => c.id === id);
  const rule = name => records.find(r => r.type === 'document' && r.fields.status === 'current' && r.fields[name] !== undefined);
  const ruleSection = (name, heading) => {
    const any = rule(name);
    return any && (records.find(r => r.fields.document === any.fields.document && r.title.includes(': ' + heading)) || any);
  };
  const domainOf = mail => (mail.fields.from.match(/@([^>\s]+)/) || [])[1] || '';
  const out = [];
  // evidence: records the finding quotes. related: useful extras, shown only to people who may read them.
  const ids = list => (list || []).filter(Boolean).map(r => r.id);
  const push = s => out.push({ ...s, evidence: ids(s.evidence), related: ids(s.related) });

  // A supplier emailed a later date than the ERP shows.
  const arrival = new Map();
  for (const po of of('purchase_order')) {
    arrival.set(po.id, po.fields.expected_date);
    const supplier = company(po.companies[0]);
    const mails = of('email').filter(m => m.refs.includes(po.id) && domainOf(m) === supplier.domain).sort((a, b) => a.date.localeCompare(b.date));
    const mail = mails.at(-1), later = mail && datesIn(mail.text).filter(d => d > po.fields.expected_date).sort().at(-1);
    if (!later) continue;
    arrival.set(po.id, later);
    push({
      id: 'po-date:' + po.id, kind: 'Supplier delay', severity: 'high', companies: po.companies, amount: 0,
      title: `${supplier.name} will be ${daysBetween(po.fields.expected_date, later)} days late with ${po.fields.sku}`,
      detail: `The ERP still expects ${po.id} on ${prettyDate(po.fields.expected_date)}. The supplier's email says ${prettyDate(later)}.`,
      action: `Update ${po.id} in the ERP to ${prettyDate(later)}.`, evidence: [po, mail]
    });
  }

  // Orders that will run out of a part, once real arrival dates are used.
  const assembly = ruleSection('rule_assembly_days', 'Assembly time');
  const buildDays = Number(assembly?.fields.rule_assembly_days || 0);
  for (const part of of('product').filter(p => p.fields.kind === 'component')) {
    let stock = part.fields.on_hand;
    const incoming = of('purchase_order').filter(o => o.fields.sku === part.id && o.fields.status === 'Open').map(o => ({ po: o, date: arrival.get(o.id), left: o.fields.qty })).sort((a, b) => a.date.localeCompare(b.date));
    const orders = of('sales_order').filter(o => o.fields.status !== 'Shipped' && get(o.fields.sku)?.fields.uses_component === part.id).sort((a, b) => a.fields.promised_date.localeCompare(b.fields.promised_date));
    for (const order of orders) {
      const need = Math.max(0, order.fields.qty - (order === orders[0] ? get(order.fields.sku).fields.on_hand : 0));
      const used = Math.min(stock, need);
      stock -= used;
      let short = need - used, ready = '', source;
      for (const lot of incoming) {
        if (!short) break;
        const take = Math.min(lot.left, short);
        if (take) { lot.left -= take; short -= take; ready = lot.date; source = lot.po; }
      }
      const missing = need - used;
      if (!missing) continue;
      const ships = ready ? addWorkingDays(ready, buildDays) : '';
      if (ships && ships <= order.fields.promised_date) continue;
      const late = ships ? daysBetween(order.fields.promised_date, ships) : 0;
      const terms = records.find(r => r.type === 'document' && r.companies.includes(order.companies[0]) && /Late delivery is charged at/.test(r.text));
      const [, pct, cap] = terms?.text.match(/charged at ([\d.]+)% .*?cap of ([\d.]+)%/s) || [];
      const charge = pct ? order.fields.amount * Math.min(Number(cap), Number(pct) * Math.ceil(late / 7)) / 100 : 0;
      push({
        id: 'shortage:' + order.id, ships, kind: 'Late order', severity: 'high', companies: order.companies, amount: order.fields.amount,
        title: `${company(order.companies[0]).name} order will miss its date by ${late} days`,
        detail: `${order.id} needs ${need} ${part.id} kits and ${used} are available. The other ${missing} arrive on ${prettyDate(ready)}, so the last pumps ship on ${prettyDate(ships)} instead of ${prettyDate(order.fields.promised_date)}.${charge ? ` The contract's late charge would be ${usd(charge)}.` : ''}`,
        action: 'Agree a part delivery in writing or approve a second source for the missing kits.', evidence: [order, part, source, source && get(out.find(s => s.id === 'po-date:' + source.id)?.evidence[1]), assembly, terms]
      });
    }
  }

  // Sales told the customer one date, the ERP plans another.
  for (const deal of of('deal').filter(d => d.fields.erp_order && d.fields.promised_delivery)) {
    const order = get(deal.fields.erp_order);
    if (!order || order.fields.promised_date <= deal.fields.promised_delivery) continue;
    const mail = of('email').find(m => m.companies.includes(deal.companies[0]) && m.text.includes(prettyDate(deal.fields.promised_delivery).replace(/ \d{4}$/, '')));
    push({
      id: 'promise:' + deal.id, kind: 'Conflicting dates', severity: 'high', companies: deal.companies, amount: order.fields.amount,
      title: `${company(deal.companies[0]).name} expects delivery ${daysBetween(deal.fields.promised_delivery, order.fields.promised_date)} days before the plan`,
      detail: `The CRM promises ${prettyDate(deal.fields.promised_delivery)}. The ERP plans ${order.id} for ${prettyDate(order.fields.promised_date)}.`,
      action: 'Tell the customer the real date now, or move the order forward.', evidence: [deal, order], related: [mail]
    });
  }

  // Discount above the approval limit.
  const limit = ruleSection('rule_max_discount_pct', 'Limits');
  for (const deal of of('deal')) {
    const max = Number(limit?.fields.rule_max_discount_pct);
    if (!limit || deal.fields.discount_pct <= max || deal.fields.stage === 'Won') continue;
    const mails = of('email').filter(m => m.companies.includes(deal.companies[0]) && m.text.includes(deal.fields.discount_pct + '%'));
    push({
      id: 'discount:' + deal.id, kind: 'Policy breach', severity: 'high', companies: deal.companies, amount: deal.fields.amount,
      title: `${deal.fields.customer} was offered ${deal.fields.discount_pct}% without approval`,
      detail: `Policy allows ${max}% without written approval from the finance director. No approval is on file for ${deal.id}.`,
      action: 'Ask the finance director for approval before the final offer goes out.', evidence: [deal, limit], related: mails
    });
  }

  // Overdue customers with an open deal.
  const credit = ruleSection('rule_credit_hold_days', 'Credit hold');
  for (const inv of of('invoice').filter(i => i.fields.status === 'Unpaid' && i.fields.due_date < asOf)) {
    const days = daysBetween(inv.fields.due_date, asOf);
    const hold = credit && days > Number(credit.fields.rule_credit_hold_days);
    const deal = of('deal').find(d => d.companies[0] === inv.companies[0] && !['Won', 'Lost'].includes(d.fields.stage));
    const mail = of('email').find(m => m.refs.includes(inv.id));
    push({
      id: 'overdue:' + inv.id, kind: hold ? 'Credit hold' : 'Overdue invoice', severity: hold ? 'high' : 'low', companies: inv.companies, amount: inv.fields.amount,
      title: hold && deal ? `${company(inv.companies[0]).name} owes ${usd(inv.fields.amount)} while we negotiate a ${usd(deal.fields.amount)} deal` : `${company(inv.companies[0]).name} is ${days} days late paying ${usd(inv.fields.amount)}`,
      detail: `${inv.id} is ${days} days past due.${hold ? ` Policy puts a customer on credit hold after ${credit.fields.rule_credit_hold_days} days, so no new order can be accepted.` : ''}`,
      action: hold ? 'Send what they need to pay and agree a payment plan before signing.' : 'Send a reminder.', evidence: [inv, hold && credit, hold && deal], related: [mail]
    });
  }

  // Invoice price differs from an agreed price.
  for (const doc of records.filter(r => r.fields.price_unit && r.title.includes('Fixed price'))) {
    for (const inv of of('invoice').filter(i => i.fields.sku === doc.fields.price_sku && nameScore(doc.fields.price_customer, i.fields.customer) >= 0.6)) {
      const diff = (inv.fields.unit_price - Number(doc.fields.price_unit)) * inv.fields.qty;
      if (!diff) continue;
      push({
        id: 'price:' + inv.id, kind: 'Billing error', severity: 'medium', companies: inv.companies, amount: Math.abs(diff),
        title: `${doc.fields.price_customer} was ${diff > 0 ? 'overcharged' : 'undercharged'} ${usd(Math.abs(diff))}`,
        detail: `${inv.id} bills ${usd(inv.fields.unit_price)} for each ${inv.fields.sku}. The agreement says ${usd(doc.fields.price_unit)}.`,
        action: diff > 0 ? `Send a credit note for ${usd(diff)}.` : 'Correct the invoice.', evidence: [inv, doc], related: [get(inv.fields.sales_order), of('email').find(m => m.refs.includes(inv.id))]
      });
    }
  }

  // Won deals nobody entered as an order.
  const handoff = ruleSection('rule_handoff_days', 'Deadline');
  for (const deal of of('deal').filter(d => d.fields.stage === 'Won' && !d.fields.erp_order)) {
    const days = workingDaysBetween(deal.fields.close_date, asOf);
    if (!handoff || days <= Number(handoff.fields.rule_handoff_days)) continue;
    push({
      id: 'handoff:' + deal.id, kind: 'Missing order', severity: 'high', companies: deal.companies, amount: deal.fields.amount,
      title: `${deal.fields.customer} signed for ${usd(deal.fields.amount)} and no order exists`,
      detail: `${deal.id} was won ${days} working days ago. The limit is ${handoff.fields.rule_handoff_days}. No parts are reserved.`,
      action: 'Enter the sales order today and send the customer a confirmation.', evidence: [deal, handoff], related: [of('email').find(m => m.companies.includes(deal.companies[0]))]
    });
  }

  // Service plans close to ending with nobody talking to the customer.
  const renewal = ruleSection('rule_renewal_window_days', 'Renewals');
  for (const acc of of('account').filter(a => a.fields.renewal_date && a.fields.service_value)) {
    const left = daysBetween(asOf, acc.fields.renewal_date), quiet = daysBetween(acc.fields.last_activity, asOf);
    if (!renewal || left < 0 || left > Number(renewal.fields.rule_renewal_window_days) || quiet < 30) continue;
    push({
      id: 'renewal:' + acc.id, kind: 'Renewal risk', severity: 'medium', companies: acc.companies, amount: acc.fields.service_value,
      title: `${acc.title}'s ${usd(acc.fields.service_value)} service plan ends in ${left} days`,
      detail: `The CRM shows no activity for ${quiet} days. Renewal talks should start ${renewal.fields.rule_renewal_window_days} days before the end.`,
      action: 'Book a meeting with the decision maker this week.', evidence: [acc, renewal], related: [of('deal').find(d => d.companies[0] === acc.id && /renewal/i.test(d.title)), of('email').find(m => m.companies.includes(acc.id))]
    });
  }

  // Payment change requests from a domain that only looks like a supplier's.
  for (const mail of of('email').filter(m => /bank (details|account)|changed banks/i.test(m.text))) {
    const domain = domainOf(mail), supplier = of('supplier').find(s => s.fields.email_domain !== domain && s.fields.email_domain.replace(/[^a-z]/g, '') === domain.replace(/[^a-z]/g, ''));
    if (!supplier) continue;
    const po = mail.refs.map(get).find(r => r?.type === 'purchase_order');
    push({
      id: 'fraud:' + mail.id, kind: 'Possible fraud', severity: 'high', companies: supplier.companies, amount: po?.fields.amount || 0,
      title: `A payment request pretends to be ${supplier.title}`,
      detail: `The email came from ${domain}. The supplier's real domain is ${supplier.fields.email_domain}. It asks for payment to a new bank account.`,
      action: `Do not pay or reply. Call the number on file, ${supplier.fields.contact_phone}.`, evidence: [mail, supplier, po, records.find(r => r.title.includes('Payment details') && r.companies.includes(supplier.id))]
    });
  }

  const rank = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || b.amount - a.amount);
}
