import { api, mode } from './api.js';
import { clearHint, deliveries, dm, flow, hint, months, short } from './charts.js';

const SYSTEMS = { crm: 'CRM', erp: 'ERP', mail: 'Email', docs: 'Documents' };
const TYPES = { account: 'Customer', deal: 'Deal', supplier: 'Supplier', product: 'Product', sales_order: 'Sales order', purchase_order: 'Purchase order', invoice: 'Invoice', email: 'Email', document: 'Document' };
const MANY = { account: 'customers', deal: 'deals', supplier: 'suppliers', product: 'products', sales_order: 'orders', purchase_order: 'purchases', invoice: 'invoices', email: 'emails', document: 'sections' };
const $ = id => document.getElementById(id);
const main = $('main'), sheet = $('sheet');
const TEAMS = { sales: 'Sales', ops: 'Operations', finance: 'Finance', hr: 'HR', exec: 'Leadership' };
let me, thread = null, running = null, lastView = '', chosen = [];

const ICONS = {
  overview: 'M3 3h8v10H3zM13 3h8v6h-8zM13 11h8v10h-8zM3 15h8v6H3z', ask: 'M21 11.5a8.5 8.5 0 0 1-12.6 7.4L3 21l2-5.2A8.5 8.5 0 1 1 21 11.5zM8.5 11.5h7', attention: 'M12 3.5 22 20.5H2zM12 10v5M12 17.8v.2',
  companies: 'M4 21V4h10v17M14 9h6v12M2 21h20M7.5 8h3M7.5 12h3M7.5 16h3', saved: 'M6 3h12v18l-6-4.5L6 21z', sources: 'M4 6c0-4 16-4 16 0v12c0 4-16 4-16 0zM4 6c0 4 16 4 16 0M4 12c0 4 16 4 16 0', team: 'M9 11a3.7 3.7 0 1 0 0-7.4A3.7 3.7 0 0 0 9 11zM2 20.5c0-8 14-8 14 0M16 4a3.6 3.6 0 0 1 0 7M18.5 14.5c2.3.7 3.5 2.7 3.5 6',
  quality: 'M12 2.5 20 6v6c0 5-3.5 8-8 9.5C7.5 20 4 17 4 12V6zM8.5 12l2.5 2.5 4.5-5', activity: 'M12 21.5a9.5 9.5 0 1 0 0-19 9.5 9.5 0 0 0 0 19zM12 7v5.5l3.5 2', send: 'M5 12h14M13 6l6 6-6 6', upload: 'M12 16V4M7 9l5-5 5 5M4 16v4h16v-4', copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  crm: 'M12 11.5a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-9 16-9 16 0', erp: 'M3 21V9l6 4V9l6 4V4h6v17zM7 17h2M12 17h2M17 17h1', mail: 'M3 5h18v14H3zM3 6l9 7 9-7', docs: 'M6 2.5h8l5 5v14H6zM14 2.5v5h5M9 12.5h7M9 16.5h7'
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'icon'); svg.setAttribute('aria-hidden', 'true'); p.setAttribute('d', ICONS[name]); svg.append(p);
  return svg;
}
const initials = name => name.split(/\s+/).map(w => w[0]).slice(0, 2).join('');
const head = (title, sub, ...side) => h('div.head', {}, h('div', {}, h('h1', {}, title), sub && h('p.soft', {}, sub)), side);
const empty = (title, text, ...more) => h('div.panel.empty', {}, h('h2', {}, title), h('p.soft', {}, text), more);

// Every value reaches the page as text, never as markup.
function h(tag, props = {}, ...kids) {
  const [name, ...cls] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (k === 'value') el.value = v; else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(9).filter(k => k !== null && k !== undefined && k !== false));
  return el;
}
const money = n => '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const day = s => { if (!s) return ''; const [y, m, d] = s.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); };
const moment = s => new Date(s).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const systemOf = id => /^(D|ACC)-/.test(id) ? 'crm' : /^EM-/.test(id) ? 'mail' : /^DOC-/.test(id) ? 'docs' : 'erp';
const cite = id => h('button.cite.' + systemOf(id), { type: 'button', onclick: () => openRecord(id), 'aria-label': `Open source ${id}` }, id);

function rich(text) {
  const inline = s => s.replace(/\[\[[^\]]*$/, '').split(/(\[\[[^\[\]]+\]\]|\*\*[^*]+\*\*)/).map(p =>
    p.startsWith('[[') ? p.slice(2, -2).split(/[,;]\s*/).map(cite) : p.startsWith('**') && p.length > 4 ? h('strong', {}, p.slice(2, -2)) : p);
  const out = [];
  let list = null;
  for (const line of text.split('\n')) {
    const item = line.match(/^\s*(?:[-*]|\d+\.)\s+(.*)/);
    if (item) { if (!list) out.push(list = h('ul')); list.append(h('li', {}, inline(item[1]))); }
    else if (line.trim()) { list = null; out.push(h('p', {}, inline(line.replace(/^#+\s*/, '')))); }
    else if (list && !/^\s*$/.test(line)) list = null;
  }
  return out;
}

// The line map: one line per system, one stop per record, all meeting at the answer.
function lineMap(stops, end) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 100 400'); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('aria-hidden', 'true');
  const rows = Object.entries(SYSTEMS).flatMap(([id, label], i) => {
    const mine = stops[id] || [], p = document.createElementNS('http://www.w3.org/2000/svg', 'path'), y = 50 + i * 100;
    p.setAttribute('d', `M0 ${y}C60 ${y} 40 200 100 200`); p.style.stroke = `var(--${id})`; if (!mine.length) p.setAttribute('class', 'idle');
    svg.append(p);
    return [h('div.name.' + id, { style: `grid-row:${i + 1}` }, id === 'docs' ? [h('span.long', {}, label), h('span.short', {}, 'Docs')] : label), h(`div.row.${id}${mine.length ? '' : '.idle'}`, { style: `grid-row:${i + 1}` }, mine)];
  });
  return h('div.map', {}, rows, svg, h('div.end', {}, h('i'), h('b', {}, end)));
}
function answerMap(records, cited) {
  const stops = {};
  for (const id of Object.keys(SYSTEMS)) {
    const mine = records.filter(r => r.source === id).sort((a, b) => cited.includes(b.id) - cited.includes(a.id));
    let shown = 0;
    stops[id] = mine.map(r => {
      const on = cited.includes(r.id);
      return h('button.stop.arrive' + (on ? '.cited' + (++shown > 3 ? '.extra' : '') : '.read'), { type: 'button', title: `${r.id} ${r.title}`, 'aria-label': `${on ? 'Used' : 'Read'}: ${r.id}, ${r.title}`, onclick: () => openRecord(r.id) }, h('i'), on && h('span', {}, r.id));
    });
  }
  return stops;
}

/* Ask */
const newThread = () => { running?.abort(); running = null; chosen = []; thread = { id: null, turns: [] }; };

function composer(small) {
  const box = h('textarea', { id: 'question', rows: small ? 1 : 3, maxlength: 2000, placeholder: small ? 'Ask a follow-up' : 'Ask about a customer, an order, a policy…', 'aria-label': 'Your question',
    onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } }, oninput: () => { box.style.height = 'auto'; box.style.height = box.scrollHeight + 'px'; } });
  const chip = (id, label) => h('button.chip' + (id ? '.' + id : ''), { type: 'button', 'aria-pressed': String(id ? chosen.includes(id) : !chosen.length), onclick: () => { chosen = id ? chosen.includes(id) ? chosen.filter(x => x !== id) : [...chosen, id] : []; if (chosen.length === 4) chosen = []; chips.replaceChildren(...all()); } }, id ? icon(id) : '', label);
  const all = () => [chip('', 'All systems'), ...Object.entries(SYSTEMS).map(([id, label]) => chip(id, label))];
  const chips = h('div.chips', { role: 'group', 'aria-label': 'Where to look' }, all());
  const form = h('form.composer', { onsubmit: e => { e.preventDefault(); if (running) return running.abort(); if (box.value.trim()) send(box.value.trim()); } }, box, h('div.under', {}, chips, h('button.btn.main.go', {}, running ? 'Stop' : ['Ask', icon('send')])));
  return form;
}
const openTalk = async id => { const full = await api.conversation(id); thread = { id, turns: toTurns(full.messages) }; if (location.hash === '#ask') drawThread(); else location.hash = 'ask'; };
const action = (name, title, text, onclick) => h('button.action', { type: 'button', onclick }, h('span.badge', {}, icon(name)), h('span', {}, h('strong', {}, title), h('span.soft', {}, text)));

async function viewAsk() {
  if (!thread) newThread();
  if (thread.turns.length) return drawThread();
  const [past, sources] = await Promise.all([api.conversations(), api.sources()]);
  const kinds = id => Object.entries(me.counts[id] || {}).map(([t, n]) => `${n} ${n === 1 ? MANY[t].replace(/s$/, '') : MANY[t]}`).join(', ');
  const recent = h('div.panel', {}, h('h2', {}, 'Recent questions'), past.length ? h('div.recent', {}, past.slice(0, 6).map(c => h('div', {},
    h('button', { onclick: () => openTalk(c.id) }, h('span', {}, c.title), h('span.soft', {}, moment(c.updated_at))),
    h('button.x', { 'aria-label': `Delete ${c.title}`, onclick: async e => { e.target.closest('div').remove(); await api.forget(c.id); } }, '×')))) : h('p.soft', {}, 'Your questions will be listed here.'));
  main.replaceChildren(h('div.askhome', {},
    h('div', {}, h('h1', {}, 'What do you need to know?'), h('p.soft', {}, `Answers come from the records ${me.user.name.split(' ')[0]} can read at ${me.company}, with a source for every fact.`), composer(false),
      h('h2', {}, 'Try asking'), h('div.tries', {}, me.examples.map(q => h('button', { type: 'button', onclick: () => send(q) }, h('span', {}, q), icon('send')))),
      h('div.head.sub', {}, h('h2', {}, 'Connected systems'), h('a', { href: '#sources' }, 'Manage')),
      h('div.systems', {}, sources.map(s => h('div.system.' + s.id, {}, h('span.badge', {}, icon(s.id)), h('strong', {}, s.label), h('span.state' + (s.last?.error ? '.bad' : ''), {}, s.last?.error ? 'Sync failed' : 'Connected'), h('span.soft', {}, kinds(s.id) || 'Nothing you can read'))))),
    h('div.rail', {}, recent, h('div.panel', {}, h('h2', {}, 'Quick actions'),
      action('upload', 'Upload a document', 'Ask about it straight away', () => { location.hash = 'sources'; }),
      action('attention', 'Review open issues', `${plural(me.openFindings, 'issue')} found across systems`, () => { location.hash = 'attention'; }),
      action('saved', 'Saved answers', 'Kept or shared with colleagues', () => { location.hash = 'saved'; }),
      me.user.groups.includes('exec') && action('team', 'Add a colleague', 'Choose what they can read', () => { location.hash = 'team'; })))));
}
function toTurns(messages) {
  const turns = [];
  for (const m of messages) if (m.role === 'user') turns.push({ question: m.content, steps: [] }); else Object.assign(turns.at(-1), { text: m.content, done: true, message: m.id, ...m.meta });
  return turns;
}
const HOW = { claude: 'Written by Claude from the records below', saved: 'Prepared example answer, checked against the records below', 'built-in': 'Written by the built-in answer engine from the records below' };

function drawTurn(t, i) {
  const body = h('div.answer', {}, t.text ? rich(t.text) : h('p.soft', { role: 'status' }, t.steps.length ? t.steps.at(-1) + '…' : t.records ? `Reading ${plural(t.records.length, 'record')}…` : 'Searching…'));
  const used = t.cited || [...(t.text || '').matchAll(/\[\[([^\[\]]+)\]\]/g)].map(m => m[1]);
  const plain = () => `${t.question}\n\n${t.text.replace(/\[\[([^\]]+)\]\]/g, '[$1]').replaceAll('**', '')}`;
  return h('article.turn', { id: 'turn' + i }, h('h2.asked', {}, t.question), t.sources && h('p.soft', {}, `Looked only in ${t.sources.map(x => SYSTEMS[x]).join(' and ')}`),
    h('div.panel', {}, t.note && h('p.note', {}, t.note), body, t.error && h('p.note', { role: 'alert' }, t.error),
      t.done && h('div.meta', {}, h('span', {}, HOW[t.mode]), t.rejected?.length ? h('span', {}, `${plural(t.rejected.length, 'source')} removed because the answer never read ${t.rejected.length === 1 ? 'it' : 'them'}`) : '',
        h('span.acts', {}, mode === 'static' && me.claude && t.mode !== 'claude' && h('button.btn', { onclick: () => { const q = t.question; thread.turns.splice(i, 1); send(q, true); } }, 'Ask Claude live'),
          h('button.btn', { onclick: async e => { const b = e.currentTarget; try { await navigator.clipboard.writeText(plain()); b.textContent = 'Copied'; } catch { b.textContent = 'Copying is blocked here'; } } }, icon('copy'), 'Copy'),
          t.message && h('button.btn', { disabled: t.kept, onclick: async e => { const b = e.currentTarget; b.disabled = true; try { await api.save(t.message); t.kept = true; b.textContent = 'Saved'; } catch (x) { b.disabled = false; b.textContent = x.message; } } }, t.kept ? 'Saved' : [icon('saved'), 'Save'])))),
    t.records?.length ? h('div.trace', {}, h('div.head', {}, h('h3', {}, 'Where this answer comes from'), h('p.key', {}, h('span', {}, h('i.on'), 'Used'), h('span', {}, h('i'), 'Read, not used'))), lineMap(answerMap(t.records, used), 'Answer')) : '');
}
function drawThread() {
  main.replaceChildren(h('div.thread', {}, h('div.head', {}, h('p.soft', {}, plural(thread.turns.length, 'question') + ' in this conversation'), h('button.btn', { onclick: () => { newThread(); viewAsk(); scrollTo(0, 0); } }, 'New question')), thread.turns.map(drawTurn), h('div.follow', {}, composer(true))));
}
async function send(question, live = false) {
  if (running) return;
  if (!thread) newThread();
  const mine = thread, t = { question, steps: [] }, ctl = running = new AbortController();
  mine.turns.push(t);
  if (location.hash === '#ask') drawThread();
  else { location.hash = 'ask'; await new Promise(done => addEventListener('viewed', done, { once: true })); }
  const at = mine.turns.length - 1, here = () => thread === mine && $('turn' + at);
  $('turn' + at)?.scrollIntoView({ block: 'start' });
  let queued = false;
  const paint = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; if (!t.done && here()) here().replaceWith(drawTurn(t, at)); }); };
  try {
    for await (const e of api.ask({ question, conversation: mine.id, sources: chosen, signal: ctl.signal, live })) {
      if (e.type === 'conversation') mine.id = e.id;
      if (e.type === 'evidence') t.records = e.records;
      if (e.type === 'step') { t.steps.push(e.label); for (const r of e.records) if (!t.records.some(x => x.id === r.id)) t.records.push(r); }
      if (e.type === 'text') t.text = e.text;
      if (e.type === 'stored') t.message = e.message;
      if (e.type === 'done') Object.assign(t, e, { done: true, sources: chosen.length ? [...chosen] : undefined });
      if (e.type === 'error') t.error = e.message;
      paint();
    }
  } catch (x) {
    if (x.status === 401) return start();
    t.error = ctl.signal.aborted ? 'Stopped.' : x.message;
  } finally {
    if (running === ctl) running = null;
    if (here()) { const had = $('question').value; drawThread(); $('question').value = had; }
  }
}

/* Overview */
const meter = (parts, label) => { const total = parts.reduce((n, p) => n + p[1], 0); return h('div.meter', { role: 'img', 'aria-label': label }, total ? parts.filter(p => p[1]).map(([cls, n]) => h('i.' + cls, { style: `flex:${n / total}` })) : ''); };
// A panel with a chart, and the same figures as a table for anyone who prefers to read them.
function panel(title, sub, chart, columns, rows, key) {
  const table = h('div.scroll', { hidden: true }, h('table', {}, h('thead', {}, h('tr', {}, columns.map(c => h('th', {}, c)))), h('tbody', {}, rows.map(r => h('tr', {}, r.map(c => h('td', {}, c)))))));
  const flip = h('button.link', { type: 'button', 'aria-pressed': 'false', onclick: () => { table.hidden = !table.hidden; chart.hidden = !table.hidden; if (key) key.hidden = chart.hidden; flip.setAttribute('aria-pressed', String(!table.hidden)); flip.textContent = table.hidden ? 'Table' : 'Chart'; } }, 'Table');
  return h('section.panel', {}, h('div.head', {}, h('div', {}, h('h2', {}, title), h('p.soft', {}, sub)), flip), key, chart, table);
}
const barRows = (rows, chase = []) => { const most = Math.max(...rows.map(r => r.value), 1); return h('div.hbars', {}, rows.map(r => hint(h('button', { type: 'button', disabled: !r.go, onclick: r.go }, h('span.t', {}, r.label), h('span.v', {}, r.text), h('span.b', {}, h('i' + (r.cls ? '.' + r.cls : ''), { style: `width:${r.value / most * 100}%` }))), r.tip)), chase.length ? h('div.list.chase', {}, chase.map(i => h('button', { type: 'button', onclick: () => openRecord(i.id) }, h('strong.grow', {}, i.company), h('span.soft', {}, i.late > 0 ? `${i.late} days late` : `due in ${-i.late} days`), h('span.v', {}, money(i.amount))))) : ''); };

async function viewOverview() {
  const o = await api.overview(), tiles = [], panels = [], sys = Object.fromEntries(Object.entries(SYSTEMS).filter(([k]) => o.flow[k]).map(([k, label]) => [k, { label, rows: o.flow[k] }]));
  const ask = q => () => { newThread(); send(q); };
  const tile = (label, value, note, bar, go) => tiles.push(h('button.tile', { type: 'button', onclick: go }, h('span.soft', {}, label), h('b', {}, value), bar, h('span.note', {}, note)));
  if (o.pipeline) tile('Open deals', short(o.pipeline.total), `${plural(o.pipeline.count, 'deal')} open, ${short(o.won.total)} already won`, meter([['won', o.won.total], ['open', o.pipeline.total]], `Won ${short(o.won.total)}, open ${short(o.pipeline.total)}`), ask('How much is in the open pipeline?'));
  if (o.orders) { const late = o.deliveries.filter(d => d.plan && (d.real || d.plan) > (d.told || d.plan)), sum = late.reduce((n, d) => n + d.amount, 0); tile('Orders to deliver', short(o.orders.total), sum ? `${short(sum)} is running late` : `${plural(o.orders.count, 'order')} on plan`, meter([['late', sum], ['open', o.orders.total - sum]], `Late ${short(sum)}`), ask('Which open orders do we have?')); }
  if (o.unpaid) tile('Unpaid invoices', short(o.unpaid.total), `${short(o.unpaid.overdue)} is past its due date`, meter([['late', o.unpaid.overdue], ['open', o.unpaid.total - o.unpaid.overdue]], `Overdue ${short(o.unpaid.overdue)}`), ask('Which invoices have not been paid?'));
  if (o.stock) { const low = o.stock.filter(p => p.stock < p.reorder); tile('Items low on stock', String(low.length), low.length ? low.map(p => p.id).join(' and ') : 'Everything is above its reorder point', meter([['late', low.length], ['open', o.stock.length - low.length]], `${low.length} of ${o.stock.length} low`), ask('What is running low in stock?')); }

  if (o.deliveries?.length) panels.push(panel('Will customers get their pumps on time?', 'What the customer was told, what the ERP plans, and what the parts allow', deliveries(o.deliveries, o.asOf, openRecord), ['Order', 'Customer', 'Told', 'Planned', 'Can ship'],
    o.deliveries.map(d => [d.id, d.company, d.told ? day(d.told) : 'Not recorded', d.plan ? day(d.plan) : 'No order', d.real ? day(d.real) : 'As planned']), h('p.key', {}, [['told', 'Told the customer'], ['plan', 'ERP plan'], ['real', 'Can really ship']].map(([c, t]) => h('span', {}, h('i.' + c), t)))));
  if (o.unpaid) panels.push(panel('Who still has to pay?', `${short(o.unpaid.total)} in ${plural(o.unpaid.count, 'unpaid invoice')}, by how late it is`, barRows(o.unpaid.bands.map(b => ({ label: b.label, value: b.amount, text: b.amount ? short(b.amount) : 'None', cls: b.late ? 'late' : '', go: b.invoices.length ? () => openRecord(b.invoices[0].id) : null, tip: [b.label, ...(b.invoices.length ? b.invoices.map(i => `${i.company}: ${money(i.amount)}`) : ['No invoices'])] })), o.unpaid.bands.flatMap(b => b.invoices).sort((a, b) => b.late - a.late).slice(0, 3)), ['Invoice', 'Customer', 'Amount', 'Days late'], o.unpaid.bands.flatMap(b => b.invoices).map(i => [i.id, i.company, money(i.amount), Math.max(0, i.late)])));
  if (o.months) panels.push(panel('When does the deal money land?', 'Deal value by closing month', months(o.months, ['Won', 'Open']), ['Month', 'Won', 'Open'], o.months.map(m => [m.month, money(m.won), money(m.open)]), h('p.key', {}, h('span', {}, h('i.sq.won'), 'Won'), h('span', {}, h('i.sq.open'), 'Open'))));
  if (o.pipeline) panels.push(panel('How far along are the open deals?', `${money(o.pipeline.total)} by sales stage`, barRows(o.pipeline.stages.map(s => ({ label: s.stage, value: s.amount, text: short(s.amount), go: s.deals.length ? () => openRecord(s.deals[0].id) : null, tip: [s.stage, ...s.deals.map(d => `${d.title}: ${money(d.amount)}`)] }))), ['Deal', 'Stage', 'Amount'], o.pipeline.stages.flatMap(s => s.deals.map(d => [d.title, s.stage, money(d.amount)]))));
  if (o.kinds.length) { const most = Math.max(...o.kinds.map(k => k.amount), 1); panels.push(h('section.panel', {}, h('div.head', {}, h('div', {}, h('h2', {}, 'Where do the systems disagree?'), h('p.soft', {}, 'Largest open issues and the systems that show them')), h('a', { href: '#attention' }, 'See all')),
    h('div.issues', {}, o.kinds.slice(0, 6).map(k => h('a', { href: '#attention' }, h('span.grow', {}, h('strong', {}, k.title), h('span.dots', {}, k.kind, k.systems.map(s => h('i.' + s, { title: SYSTEMS[s] })))), h('span.v', {}, k.amount ? short(k.amount) : 'Dates'), h('span.b', {}, h('i', { style: `width:${k.amount / most * 100}%` })))) ),
    h('p.key', {}, Object.keys(sys).map(s => h('span', {}, h('i.sq.' + s), SYSTEMS[s]))))); }
  if (o.stock) panels.push(panel('Is there enough stock?', 'The line marks the reorder point. A full bar is four times that', h('div.hbars.stock', {}, o.stock.map(p => { const top = p.reorder * 4, low = p.stock < p.reorder; return hint(h('button', { type: 'button', onclick: () => openRecord(p.id) }, h('span.t', {}, p.title.replace(/^(KX|MV)-\d+ /, `${p.id} `)), h('span.v', {}, low && h('em', {}, '▲ Low'), String(p.stock)), h('span.soft.on', {}, p.coming ? `${p.coming} more on order` : 'None on order'), h('span.b', {}, h('i' + (low ? '.late' : ''), { style: `width:${Math.min(100, p.stock / top * 100)}%` }), h('u'))), [p.title, `${p.stock} in stock, reorder at ${p.reorder}`, p.coming ? `${p.coming} on order` : 'None on order']); })),
    ['Item', 'In stock', 'Reorder point', 'On order'], o.stock.map(p => [p.title, p.stock, p.reorder, p.coming])));

  const box = h('input', { id: 'hero-q', maxlength: 2000, placeholder: 'Ask about a customer, an order, a policy…', 'aria-label': 'Your question' });
  main.replaceChildren(h('section.hero', {}, h('div.lead', {}, h('h1', {}, o.touched ? `${short(o.touched)} of business needs a decision` : 'Nothing needs a decision today'),
      h('p', {}, o.touched ? `Throughline read every system against the others and found ${plural(o.open, 'issue')}. The amount is the deals, orders and invoices involved, not a loss.` : 'Throughline read every system against the others and found no open issues.'),
      h('form', { onsubmit: e => { e.preventDefault(); if (box.value.trim()) ask(box.value.trim())(); } }, box, h('button.btn', { 'aria-label': 'Ask' }, icon('send'))),
      h('div.ex', {}, me.examples.slice(0, 2).map(q => h('button', { type: 'button', onclick: ask(q) }, q)))),
    flow(sys, o.open, openRecord)), h('div.tiles', {}, tiles), h('div.panels', {}, panels));
}

/* Needs attention */
let show = 'open';
async function viewAttention() {
  const all = await api.findings(), open = all.filter(f => !f.handled), sets = { open: ['Open', open], high: ['Urgent', open.filter(f => f.severity === 'high')], done: ['Handled', all.filter(f => f.handled)] };
  const rows = sets[show][1].slice().sort((a, b) => b.amount - a.amount);
  const draw = f => h(`article.panel.finding.${f.severity}${f.handled ? '.done' : ''}`, {},
    h('div.head', {}, h('p.kind', {}, f.severity === 'high' && !f.handled ? '▲ ' : '', f.kind), h('b.amount', {}, f.amount ? money(f.amount) : 'Dates')), h('h2', {}, f.title), h('p', {}, f.detail),
    h('p.next', {}, h('strong', {}, 'Next step'), f.action), h('div.cites', {}, f.evidence.map(cite)),
    h('div.head', {}, h('p.soft', {}, f.handled ? `Handled by ${f.handled.by}, ${moment(f.handled.at)}` : ''), h('button.btn', { onclick: async () => { await api.handle(f.id, !f.handled); await refresh(); viewAttention(); } }, f.handled ? 'Reopen' : 'Mark handled')));
  main.replaceChildren(head(open.length ? `${plural(open.length, 'issue')} ${open.length === 1 ? 'needs' : 'need'} attention` : 'Nothing needs attention', 'Found by checking the CRM, ERP, email and policies against each other. The amount is the order, deal or invoice involved, not a loss.',
    h('div.tabs', { role: 'group', 'aria-label': 'Show' }, Object.entries(sets).map(([k, [label, list]]) => h('button', { 'aria-pressed': String(k === show), onclick: () => { show = k; viewAttention(); } }, `${label} ${list.length}`)))),
  rows.length ? h('div.findings', {}, rows.map(draw)) : empty(show === 'done' ? 'Nothing handled yet' : 'All clear', show === 'done' ? 'Issues you mark as handled move here.' : 'New issues appear after the next sync.'));
}

/* Companies */
async function viewCompanies() {
  const list = await api.companies(), most = Math.max(...list.map(c => c.total));
  const row = c => h('a', { href: '#company-' + c.id }, h('span.face', {}, initials(c.name)), h('strong.grow', {}, c.name), c.signals ? h('span.flag', {}, '▲ ' + plural(c.signals, 'issue')) : '',
    h('span.bars', { role: 'img', 'aria-label': Object.entries(SYSTEMS).map(([s, l]) => `${l} ${c.counts[s] || 0}`).join(', ') }, Object.keys(SYSTEMS).map(s => c.counts[s] ? h('i.' + s, { style: `width:${c.counts[s] / most * 100}%` }) : '')), h('span.num', {}, c.total));
  const group = (title, kind) => { const rows = list.filter(c => c.kind === kind); return h('section.panel', {}, h('h2', {}, title), h('div.list', {}, rows.length ? rows.map(row) : h('p.soft', {}, 'None you can read.'))); };
  main.replaceChildren(head('Every company, joined across systems', 'The bar shows how many records you can read about each one.', h('p.key', {}, Object.entries(SYSTEMS).map(([s, l]) => h('span', {}, h('i.sq.' + s), l)))), h('div.panels.start', {}, group('Customers', 'customer'), group('Suppliers', 'supplier')));
}
const recordRow = r => h('button.' + r.source, { type: 'button', onclick: () => openRecord(r.id) }, h('span.badge', {}, icon(r.source)), h('span.grow', {}, h('strong', {}, r.title), h('span.soft', {}, `${TYPES[r.type]} ${r.id}`)), h('span.soft', {}, day(r.date)));
async function viewCompany(id) {
  const c = await api.company(id);
  main.replaceChildren(h('a.back', { href: '#companies' }, 'All companies'), head(c.name, c.aliases.length > 1 ? 'One company, matched from the names below' : `Only one system lists this ${c.kind} by name`, h('button.btn.main', { onclick: () => { newThread(); send(`What is going on with ${c.name}?`); } }, 'Ask what is going on')),
    h('div.aliases', {}, c.aliases.map(a => h('span.' + a.system.toLowerCase(), {}, h('strong', {}, a.system), a.name)), c.domain && h('span.mail', {}, h('strong', {}, 'Email'), '@' + c.domain)),
    h('div.panels.start', {}, h('section.panel', {}, h('h2', {}, 'Issues'), c.signals.length ? c.signals.map(f => h('div.mini', {}, h('h3', {}, f.title), h('p', {}, f.detail), h('div.cites', {}, f.evidence.map(cite)))) : h('p.soft', {}, 'No issues that you can see.')),
      h('section.panel', {}, h('h2', {}, 'Timeline'), h('div.list.time', {}, c.records.map(recordRow)))));
}

/* Saved answers */
async function viewSaved() {
  const list = await api.saved(), redraw = async work => { await work; viewSaved(); };
  main.replaceChildren(head('Saved answers', 'Kept word for word, with their sources. A shared answer is shown only to people who may read every record behind it.'),
    list.length ? h('div.findings', {}, list.map(a => h('article.panel', {}, h('div.head', {}, h('h2', {}, a.question), a.shared && h('span.pill', {}, a.mine ? 'Shared' : `From ${a.name}`)), h('div.answer.clip', {}, rich(a.content)),
      h('button.link', { onclick: e => { const open = e.target.previousSibling.classList.toggle('clip'); e.target.textContent = open ? 'Show all' : 'Show less'; } }, 'Show all'),
      h('div.head', {}, h('p.soft', {}, `Saved ${moment(a.at)}`), a.mine && h('span.acts', {}, h('button.btn', { onclick: () => redraw(api.share(a.id, !a.shared)) }, a.shared ? 'Stop sharing' : 'Share'), h('button.btn', { onclick: () => redraw(api.unsave(a.id)) }, 'Remove'))))))
      : empty('No saved answers yet', 'Ask a question, then press Save under the answer.', h('button.btn.main', { onclick: () => { newThread(); location.hash = 'ask'; } }, 'Ask a question')));
}

/* Sources */
async function viewSources() {
  const list = await api.sources(), status = h('p', { role: 'status' }), results = h('div.list');
  const change = l => !l ? 'Not synced yet' : l.error ? `Failed: ${l.error}` : `Synced ${moment(l.at)}` + (l.added || l.updated || l.removed ? `. ${l.added} added, ${l.updated} changed, ${l.removed} removed` : '. Nothing new');
  const title = h('input', { id: 'doc-title', maxlength: 140, required: true }), text = h('textarea', { id: 'doc-text', rows: 6, required: true }), groups = h('select', { id: 'doc-groups' }, h('option', { value: 'team' }, 'My team and leadership'), h('option', { value: 'all' }, 'Everyone'));
  const file = h('input', { id: 'doc-file', type: 'file', accept: '.txt,.md,text/plain,text/markdown', onchange: async () => { const f = file.files[0]; if (!f) return; text.value = await f.text(); title.value ||= f.name.replace(/\.\w+$/, ''); } });
  const find = async q => results.replaceChildren(...(q.trim() ? (await api.search(q)).map(recordRow) : []));
  let timer;
  main.replaceChildren(head('Connected systems', 'Only rows that changed are stored, and one failing system never stops the others.', api.sync && h('button.btn.main', { onclick: async e => { e.target.disabled = true; e.target.textContent = 'Syncing…'; await api.sync(); await refresh(); viewSources(); } }, 'Sync now')),
    h('div.systems', {}, list.map(s => h('div.system.big.' + s.id, {}, h('span.badge', {}, icon(s.id)), h('strong', {}, s.label), h('span.state' + (s.last?.error ? '.bad' : ''), {}, s.last?.error ? 'Sync failed' : 'Connected'), h('b', {}, s.records), h('span', {}, `records from ${s.format}`), h('span.soft', {}, change(s.last))))),
    h('div.panels', {},
      h('form.panel.form', { onsubmit: async e => { e.preventDefault(); try { const r = await api.addDocument({ title: title.value, text: text.value, groups: groups.value }); status.textContent = `Added as ${r.id} in ${plural(r.sections, 'section')}. You can ask about it now.`; title.value = text.value = file.value = ''; refresh(); } catch (x) { status.textContent = x.message; } } },
        h('h2', {}, 'Add a document'), h('label', {}, 'Text or Markdown file', file), h('label', {}, 'Title', title), h('label', {}, 'Text', text), h('label', {}, 'Who can read it', groups), h('button.btn.main', {}, 'Add document'), status),
      h('div.stack', {}, h('section.panel.form', {}, h('h2', {}, 'Search the records'), h('label', {}, 'Words, names or ids', h('input', { id: 'find', type: 'search', placeholder: 'Try: seal kits', oninput: e => { clearTimeout(timer); timer = setTimeout(() => find(e.target.value), 200); } })), results),
        h('section.panel', {}, h('h2', {}, 'Connect another tool'), h('p.soft', {}, 'Any tool that can send a web request, such as Zapier, Make or a script, can push rows here. Set INGEST_TOKEN on the server first.'),
          h('pre.code', {}, `POST ${mode === 'server' ? location.origin : 'https://your-server'}/api/ingest\nAuthorization: Bearer YOUR_TOKEN\nContent-Type: application/json\n\n{ "system": "crm", "kind": "deals",\n  "rows": [{ "id": "D-130", … }] }`)))));
}

/* Team */
async function viewTeam() {
  const list = await api.team(), most = Object.fromEntries(Object.keys(SYSTEMS).map(s => [s, Math.max(...list.map(p => p.access[s]), 1)])), status = h('p', { role: 'alert' });
  const field = (id, label, props = {}) => { const i = h('input', { id, required: true, maxlength: 80, ...props }); return [h('label', {}, label, i), i]; };
  const [n, name] = field('new-name', 'Name', { autocomplete: 'off' }), [t, title] = field('new-title', 'Job title', { autocomplete: 'off' }), [p, pass] = field('new-pass', 'First password, at least 8 characters', { type: 'password', minlength: 8, maxlength: 200, autocomplete: 'new-password' });
  const boxes = Object.entries(TEAMS).map(([id, label]) => [id, h('input', { id: 'team-' + id, type: 'checkbox' }), label]);
  main.replaceChildren(head('Who can read what', 'Teams decide access. It is checked on the server before every search, answer and dashboard figure.'),
    h('div.panels', {}, h('section.panel.wide', {}, h('h2', {}, plural(list.length, 'person').replace('persons', 'people')), h('div.people', {}, list.map(x => h('div' + (x.disabled ? '.off' : ''), {}, h('span.face', {}, initials(x.name)), h('div.grow', {}, h('strong', {}, x.name), h('span.soft', {}, x.title), h('div.pills', {}, x.groups.map(g => h('span.pill', {}, TEAMS[g] || g)))),
      h('div.reach', {}, Object.entries(SYSTEMS).map(([s, l]) => h('div.' + s, {}, h('span.soft', {}, l), h('span.b', {}, h('i', { style: `width:${x.access[s] / most[s] * 100}%` })), h('span.num', {}, x.access[s])))),
      x.demo ? h('span.soft', {}, 'Demo person') : h('button.btn', { onclick: async e => { e.target.disabled = true; try { await api.setAccess(x.id, !x.disabled); viewTeam(); } catch (y) { e.target.disabled = false; status.textContent = y.message; } } }, x.disabled ? 'Turn on access' : 'Turn off access'))))),
    h('form.panel.form', { onsubmit: async e => { e.preventDefault(); try { await api.addPerson({ name: name.value, title: title.value, password: pass.value, groups: boxes.filter(b => b[1].checked).map(b => b[0]) }); await refresh(); viewTeam(); } catch (x) { status.textContent = x.message; } } },
      h('h2', {}, 'Add a colleague'), n, t, h('fieldset', {}, h('legend', {}, 'Teams'), boxes.map(([, box, label]) => h('label.check', {}, box, label))), mode === 'server' && p, h('button.btn.main', {}, 'Add colleague'), status)));
}

/* Quality */
async function viewQuality() {
  const q = await api.quality(), good = c => !c.missing.length && !c.unsaid.length;
  const row = c => h('div', { id: 'case-' + q.cases.indexOf(c) }, h('span.grow', {}, h('strong', {}, c.question), h('span.soft', {}, `Asked as ${c.user}. ${plural(c.read, 'record')} read.`)), good(c) ? h('span.ok', {}, '✓ Correct') : h('span.flag', {}, '▲ ' + (c.missing.length ? 'Missed ' + c.missing.join(', ') : `Didn't say "${c.unsaid.join('", "')}"`)));
  main.replaceChildren(head('Does it answer correctly?', 'Every test question has known sources and facts that the answer must state. The test runs on the built-in answer engine each time you open this page.'),
    h('div.tiles', {}, [[`${q.answered} of ${q.cases.length}`, 'answers state the right facts', [['won', q.answered], ['late', q.cases.length - q.answered]]], [`${q.found} of ${q.needed}`, 'needed records found', [['won', q.found], ['late', q.needed - q.found]]], [String(q.leaks.length), `access leaks in ${q.checks.toLocaleString('en-US')} checks`, [['won', q.checks - q.leaks.length], ['late', q.leaks.length]]]].map(([b, l, m]) => h('div.tile', {}, h('span.soft', {}, l), h('b', {}, b), meter(m, l)))),
    h('section.panel', {}, h('h2', {}, 'One square per question'), h('div.cells', {}, q.cases.map((c, i) => hint(h('button' + (good(c) ? '' : '.miss'), { type: 'button', 'aria-label': `${c.question}, ${good(c) ? 'correct' : 'not correct'}`, onclick: () => $('case-' + i).scrollIntoView({ block: 'center' }) }, good(c) ? '' : '▲'), [c.question, good(c) ? 'Correct' : 'Not correct']))),
      h('div.list', {}, [...q.cases].sort((a, b) => good(a) - good(b)).map(row))));
}

/* Activity */
async function viewActivity() {
  const cap = x => x[0].toUpperCase() + x.slice(1), d = a => a.detail;
  const say = a => a.action === 'question' ? `Asked "${d(a).question}" and got ${plural(d(a).cited.length, 'source')}` : a.action === 'record opened' ? `Opened ${d(a).id}` : a.action === 'login' ? `Signed in as ${d(a).user}` : a.action === 'login failed' ? `Failed sign-in as ${d(a).user}` : a.action === 'sync' ? 'Synced all systems' :
    d(a).finding || d(a).question || d(a).name ? `${cap(a.action)}: ${d(a).finding || d(a).question || d(a).name}` : 'added' in d(a) ? `${cap(a.action)} (${d(a).added} added, ${d(a).updated} changed)` : cap(a.action);
  const rows = await api.activity();
  main.replaceChildren(head('Who asked and opened what', 'The last 100 actions. Only leadership can see this page.'), h('section.panel', {}, h('div.list', {}, rows.map(a => h('div', {}, h('span.face', {}, a.name ? initials(a.name) : '·'), h('span.grow', {}, h('strong', {}, a.name || 'System'), h('span.soft', {}, say(a))), h('span.soft', {}, moment(a.at)))))));
}

/* Record sheet */
const HIDE = new Set(['id', 'account', 'name', 'note', 'document', 'from', 'to']);
async function openRecord(id) {
  let r;
  try { r = await api.record(id); } catch (x) { r = null; }
  const close = h('button.btn', { onclick: () => sheet.close() }, 'Close');
  if (!r) sheet.replaceChildren(h('div.sheethead', {}, h('h2', { id: 'sheet-title' }, 'You can\'t open this record'), close), h('div.sheetbody', {}, h('p', {}, `${id} is not in the records that ${me.user.name} can read.`)));
  else {
    const nice = (k, v) => /amount|price|cost|value/.test(k) && typeof v === 'number' ? money(v) : /date|activity|delivery/.test(k) ? day(v) : k === 'discount_pct' ? v + '%' : String(v);
    const fields = r.source === 'docs' ? [['Status', r.fields.status === 'superseded' ? 'Replaced by a newer version' : 'In force'], ['Date', day(r.date)]] : r.source === 'mail' ? [['Date', day(r.date)]] : Object.entries(r.fields).filter(([k, v]) => !HIDE.has(k) && v !== '' && v !== null).map(([k, v]) => [(k[0].toUpperCase() + k.slice(1)).replaceAll('_', ' ').replace(' pct', '').replace('Sku', 'SKU').replace('Erp', 'ERP'), nice(k, v)]);
    sheet.replaceChildren(h('div.sheethead.' + r.source, {}, h('div', {}, h('p.soft', {}, `${SYSTEMS[r.source]}, ${TYPES[r.type].toLowerCase()} ${r.id}`), h('h2', { id: 'sheet-title' }, r.title)), close),
      h('div.sheetbody', {}, ['mail', 'docs'].includes(r.source) ? h('pre', {}, r.text) : r.fields.note ? h('p', {}, r.fields.note) : '', h('dl', {}, fields.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
        r.refs.length ? h('div', {}, h('p.soft', {}, 'Mentions'), r.refs.map(cite)) : ''));
  }
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
}
sheet.addEventListener('click', e => { if (e.target === sheet) sheet.close(); });

function changePassword() {
  const now = h('input', { id: 'pw-now', type: 'password', autocomplete: 'current-password', required: true }), next = h('input', { id: 'pw-next', type: 'password', autocomplete: 'new-password', minlength: 8, required: true }), status = h('p', { role: 'status' });
  sheet.replaceChildren(h('div.sheethead', {}, h('h2', { id: 'sheet-title' }, 'Change your password'), h('button.btn', { onclick: () => sheet.close() }, 'Close')), h('form.sheetbody.form', { onsubmit: async e => { e.preventDefault(); try { await api.changePassword(now.value, next.value); status.textContent = 'Your password is changed.'; now.value = next.value = ''; } catch (x) { status.textContent = x.message; } } },
    h('label', {}, 'Current password', now), h('label', {}, 'New password, at least 8 characters', next), h('button.btn.main', {}, 'Change password'), status));
  sheet.showModal();
}

/* Shell */
const lead = () => me.user.groups.includes('exec');
const VIEWS = { overview: ['Overview', viewOverview], ask: ['Ask', viewAsk], attention: ['Issues', viewAttention], companies: ['Companies', viewCompanies], saved: ['Saved answers', viewSaved], sources: ['Sources', viewSources], team: ['Team', viewTeam, lead], quality: ['Quality', viewQuality], activity: ['Activity', viewActivity, () => mode === 'server' && lead()] };
const allowed = k => VIEWS[k] && (!VIEWS[k][2] || VIEWS[k][2]());
async function route() {
  clearHint();
  const hash = location.hash.slice(1), company = hash.match(/^company-(.+)/)?.[1], name = company ? 'companies' : allowed(hash) ? hash : 'overview', key = hash || 'overview';
  drawNav(name);
  try { await (company ? viewCompany(decodeURIComponent(company)) : VIEWS[name][1]()); }
  catch (x) { if (x.status === 401) return start(); console.error(x); main.replaceChildren(empty('This page didn\'t load', x.message)); }
  if (key !== lastView) { scrollTo(0, 0); lastView = key; }
  dispatchEvent(new Event('viewed'));
}
function drawNav(current) {
  $('quick').hidden = current === 'ask' || current === 'overview';
  $('nav').replaceChildren(...Object.entries(VIEWS).filter(([k]) => allowed(k)).map(([k, [label]]) => h('a', { href: '#' + k, 'aria-current': k === current ? 'page' : null }, icon(k), h('span', {}, label), k === 'attention' && me.openFindings ? h('b', {}, me.openFindings) : '')));
  const nav = $('nav'), on = nav.querySelector('[aria-current]');
  if (on && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = on.offsetLeft - 60;
}
async function refresh() { me = await api.me(); drawWho(); drawNav(location.hash.startsWith('#company-') ? 'companies' : allowed(location.hash.slice(1)) ? location.hash.slice(1) : 'overview'); }
function drawWho() {
  $('who').replaceChildren(h('span.face', {}, initials(me.user.name)), ...(mode === 'static'
    ? [h('select', { id: 'person', 'aria-label': 'View as', onchange: async e => { api.switchUser(e.target.value); newThread(); await refresh(); if (location.hash.startsWith('#company-')) location.hash = 'companies'; else route(); } }, me.users.map(u => h('option', { value: u.id, selected: u.id === me.user.id }, `${u.name}, ${u.title.toLowerCase()}`)))]
    : [h('span.id', {}, h('strong', {}, me.user.name), h('span.soft', {}, me.user.title)), me.open ? '' : h('button.btn', { onclick: changePassword }, 'Password'), h('button.btn', { onclick: async () => { await api.logout(); newThread(); location.hash = ''; showLogin(); } }, me.open ? 'Switch person' : 'Sign out')]));
}
const shell = on => { $('side').hidden = $('top').hidden = !on; $('app').className = on ? '' : 'bare'; };

async function start() {
  try { me = await api.me(); } catch (x) { if (x.status === 401) return showLogin(); throw x; }
  shell(true); drawWho();
  $('foot').textContent = `${me.company}, its people, records and figures are made up. The demo's date is ${day(me.asOf)}.` + (mode === 'static' ? ' Switch person at the top right to see how access changes everything.' : '');
  route();
}
async function showLogin() {
  shell(false); lastView = '';
  const info = await api.people(), error = h('p', { role: 'alert' });
  const user = h('select', { id: 'login-user' }, info.users.map(u => h('option', { value: u.id }, `${u.name}, ${u.title.toLowerCase()}`))), password = h('input', { id: 'login-password', type: 'password', autocomplete: 'current-password', required: true });
  const enter = id => async e => { e.currentTarget.disabled = true; try { await api.visit(id); newThread(); start(); } catch (x) { e.target.closest('button').disabled = false; error.textContent = x.message; } };
  const form = info.open
    ? h('div.form', {}, h('h2', {}, 'Who would you like to be?'), h('p.soft', {}, 'Each person sees different records, so the same question can get a different answer.'),
      h('div.people', {}, info.users.map(u => h('button.btn', { onclick: enter(u.id) }, h('span.face', {}, initials(u.name)), h('span.id', {}, h('strong', {}, u.name), h('span.soft', {}, u.title))))), error,
      h('p.soft', {}, `No sign-up. ${info.company} and its records are made up. All visitors share this demo and it starts over each day, so please don't add anything private.`))
    : h('form.form', { onsubmit: async e => { e.preventDefault(); try { await api.login(user.value, password.value); newThread(); start(); } catch (x) { error.textContent = x.message; } } }, h('h2', {}, 'Sign in to Throughline'), h('label', {}, 'Person', user), h('label', {}, 'Password', password), h('button.btn.main', {}, 'Sign in'), error);
  main.replaceChildren(h('div.login', {}, h('div.art', {}, h('h1', {}, 'One answer from every system'), h('p', {}, `Throughline reads the CRM, ERP, email and documents of ${info.company} together, answers with sources, and finds what no single system shows.`), art()), form));
}
function art() {
  const rows = n => Array.from({ length: n }, (_, i) => ({ id: '', title: 'A record', issue: i % 5 === 2 }));
  const f = flow({ crm: { label: 'CRM', rows: rows(9) }, erp: { label: 'ERP', rows: rows(13) }, mail: { label: 'Email', rows: rows(8) }, docs: { label: 'Documents', rows: rows(16) } }, 1, () => {}, 'answer');
  f.classList.add('plain'); f.inert = true; f.setAttribute('aria-hidden', 'true');
  return f;
}
$('quick').addEventListener('submit', e => { e.preventDefault(); const q = $('quick-q').value.trim(); if (q) { $('quick-q').value = ''; newThread(); send(q); } });
addEventListener('hashchange', route);
addEventListener('claude-ready', () => { if (me) refresh(); });
start().catch(x => { main.replaceChildren(h('p.wait', { role: 'alert' }, 'The app could not start. ' + x.message)); });
