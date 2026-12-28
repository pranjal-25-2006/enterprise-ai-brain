// Reads each system's own export format. A live connector replaces one function and returns the same rows.
import fs from 'node:fs';
import path from 'node:path';

const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const list = (dir, ext) => fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith(ext)).sort().map(f => path.join(dir, f)) : [];

export function parseCsv(text) {
  const rows = [[]];
  let cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
    else if (c === '"') quoted = true;
    else if (c === ',') { rows.at(-1).push(cell); cell = ''; }
    else if (c === '\n') { rows.at(-1).push(cell); cell = ''; rows.push([]); }
    else cell += c;
  }
  if (cell || rows.at(-1).length) rows.at(-1).push(cell);
  const [head, ...body] = rows.filter(r => r.length > 1);
  return body.map(r => Object.fromEntries(head.map((h, i) => [h, /^-?\d+(\.\d+)?$/.test(r[i]) ? Number(r[i]) : r[i] ?? ''])));
}

export function parseEml(text, mailbox) {
  const cut = text.indexOf('\n\n');
  const head = {};
  for (const line of text.slice(0, cut).replace(/\n[ \t]+/g, ' ').split('\n')) { const i = line.indexOf(':'); if (i > 0) head[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim(); }
  const when = /^\d{4}-\d\d-\d\d/.test(head.date) ? head.date.slice(0, 10) : new Date(head.date).toISOString().slice(0, 10);
  return { id: head['x-record-id'] || head['message-id'], date: when, from: head.from || '', to: head.to || '', subject: head.subject || '(no subject)', mailbox, body: text.slice(cut + 2).trim() };
}

export function parseDoc(text) {
  const [, front, body] = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/) || [];
  if (!front) throw new Error('Document has no front matter');
  return { meta: Object.fromEntries(front.split('\n').map(l => { const i = l.indexOf(':'); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })), body };
}

export const connectors = dir => ({
  crm: { label: 'CRM', format: 'JSON export', pull: () => JSON.parse(read(path.join(dir, 'crm.json'))) },
  erp: { label: 'ERP', format: 'CSV exports', pull: () => Object.fromEntries(['suppliers', 'inventory', 'sales_orders', 'purchase_orders', 'invoices'].map(t => [t, parseCsv(read(path.join(dir, 'erp', t + '.csv')))])) },
  mail: { label: 'Email', format: 'EML files', pull: () => ['sales', 'operations', 'finance', 'leadership'].flatMap(box => list(path.join(dir, 'mail', box), '.eml').map(f => parseEml(read(f), box))) },
  docs: { label: 'Documents', format: 'Markdown files', pull: () => list(path.join(dir, 'docs'), '.md').map(f => parseDoc(read(f))) }
});
export const loadCompany = dir => JSON.parse(read(path.join(dir, 'company.json')));
