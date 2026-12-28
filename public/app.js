import { api, mode } from './api.js';

const SYSTEMS = { crm: 'CRM', erp: 'ERP', mail: 'Email', docs: 'Documents' };
const TYPES = { account: 'Customer', deal: 'Deal', supplier: 'Supplier', product: 'Product', sales_order: 'Sales order', purchase_order: 'Purchase order', invoice: 'Invoice', email: 'Email', document: 'Document' };
const MANY = { account: 'customers', deal: 'deals', supplier: 'suppliers', product: 'products', sales_order: 'orders', purchase_order: 'purchases', invoice: 'invoices', email: 'emails', document: 'sections' };
const $ = id => document.getElementById(id);
const main = $('main'), sheet = $('sheet');
let me, thread = null, running = null, lastView = '';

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
const newThread = () => { running?.abort(); running = null; thread = { id: null, turns: [] }; };

function composer(small) {
  const box = h('textarea', { id: 'question', rows: 1, maxlength: 2000, placeholder: small ? 'Ask a follow-up' : 'Ask about a customer, an order, a policy…', 'aria-label': 'Your question',
    onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } }, oninput: () => { box.style.height = 'auto'; box.style.height = box.scrollHeight + 'px'; } });
  const form = h('form.composer', { onsubmit: e => { e.preventDefault(); if (running) return running.abort(); if (box.value.trim()) send(box.value.trim()); } }, box, h('button.go', {}, running ? 'Stop' : 'Ask'));
  return form;
}

async function viewAsk() {
  if (!thread) newThread();
  if (thread.turns.length) return drawThread();
  const past = await api.conversations();
  const kinds = {};
  for (const [id, types] of Object.entries(me.counts)) kinds[id] = Object.entries(types).map(([t, n]) => h('span.stop', {}, h('i'), h('span', {}, `${n} ${n === 1 ? MANY[t].replace(/s$/, '') : MANY[t]}`)));
  main.replaceChildren(
    h('section.band.askband', {}, h('h1', {}, `What do you need to know about ${me.company}?`), composer(false), h('div.examples', {}, me.examples.map(q => h('button', { type: 'button', onclick: () => send(q) }, q)))),
    h('section.wrap', {}, h('div.maphead', {}, h('h2', {}, 'Four systems, one answer'), h('p.soft', {}, `What ${me.user.name.split(' ')[0]} can read`)), lineMap(kinds, 'Your answer')),
    past.length ? h('section.wrap', { style: 'padding-top:0' }, h('h2', {}, 'Your earlier questions'), h('div.past', {}, past.map(c => h('div', {},
      h('button', { onclick: async () => { const full = await api.conversation(c.id); thread = { id: c.id, turns: toTurns(full.messages) }; drawThread(); } }, c.title),
      h('button.soft', { 'aria-label': `Delete ${c.title}`, onclick: async e => { e.target.closest('div').remove(); await api.forget(c.id); } }, 'Delete'))))) : '');
}
function toTurns(messages) {
  const turns = [];
  for (const m of messages) if (m.role === 'user') turns.push({ question: m.content, steps: [] }); else Object.assign(turns.at(-1), { text: m.content, done: true, ...m.meta });
  return turns;
}
const HOW = { claude: 'Written by Claude from the records below', saved: 'Prepared example answer, checked against the records below', 'built-in': 'Written by the built-in answer engine from the records below' };

function drawTurn(t, i) {
  const body = h('div.answer', {}, t.text ? rich(t.text) : h('p.soft', { role: 'status' }, t.steps.length ? t.steps.at(-1) + '…' : t.records ? `Reading ${plural(t.records.length, 'record')}…` : 'Searching the four systems…'));
  const used = t.cited || [...(t.text || '').matchAll(/\[\[([^\[\]]+)\]\]/g)].map(m => m[1]);
  return h('article.turn', { id: 'turn' + i }, h('div.said', {}, h('h2', {}, t.question), t.note && h('p.note', {}, t.note), body,
    t.error && h('p.note', { role: 'alert' }, t.error),
    t.done && h('div.meta', {}, h('span', {}, HOW[t.mode]), t.rejected?.length ? h('span', {}, `${plural(t.rejected.length, 'source')} removed because the answer never read ${t.rejected.length === 1 ? 'it' : 'them'}`) : '',
      mode === 'static' && me.claude && t.mode !== 'claude' && h('button.btn', { onclick: () => { const q = t.question; thread.turns.splice(i, 1); send(q, true); } }, 'Ask Claude live'))),
    t.records?.length ? [h('div.maphead', {}, h('h3', {}, 'Where this answer comes from'), h('p.key', {}, h('span', {}, h('i.on'), 'Used'), h('span', {}, h('i'), 'Read, not used'))), lineMap(answerMap(t.records, used), 'Answer')] : '');
}
function drawThread() {
  const turns = h('section.wrap', {}, thread.turns.map(drawTurn));
  main.replaceChildren(turns, h('section.band.askband.small', {}, composer(true), h('div.examples', {}, h('button', { onclick: () => { newThread(); viewAsk(); } }, 'Start a new question'))));
}
async function send(question, live = false) {
  if (running) return;
  if (!thread) newThread();
  const mine = thread, t = { question, steps: [] }, ctl = running = new AbortController();
  mine.turns.push(t);
  drawThread();
  const at = mine.turns.length - 1, here = () => thread === mine && $('turn' + at);
  if (location.hash.slice(1) !== 'ask' && location.hash) location.hash = 'ask';
  $('turn' + at).scrollIntoView({ block: 'start' });
  let queued = false;
  const paint = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; if (!t.done && here()) here().replaceWith(drawTurn(t, at)); }); };
  try {
    for await (const e of api.ask({ question, conversation: mine.id, signal: ctl.signal, live })) {
      if (e.type === 'conversation') mine.id = e.id;
      if (e.type === 'evidence') t.records = e.records;
      if (e.type === 'step') { t.steps.push(e.label); for (const r of e.records) if (!t.records.some(x => x.id === r.id)) t.records.push(r); }
      if (e.type === 'text') t.text = e.text;
      if (e.type === 'done') Object.assign(t, e, { done: true });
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

/* Needs attention */
async function viewAttention() {
  const all = await api.findings(), open = all.filter(f => !f.handled);
  const draw = f => h(`article.finding.${f.severity}${f.handled ? '.done' : ''}`, {},
    h('div', {}, h('div.amount', {}, f.amount ? money(f.amount) : 'Dates'), h('div.kind', {}, f.kind)),
    h('div.body', {}, h('h3', {}, f.title), h('p', {}, f.detail), h('p', {}, h('strong', {}, 'Next step: '), f.action), h('div', {}, f.evidence.map(cite)), f.handled && h('p.soft', {}, `Handled by ${f.handled.by}, ${moment(f.handled.at)}`)),
    h('div.side', {}, h('button.btn', { onclick: async () => { await api.handle(f.id, !f.handled); await refresh(); viewAttention(); } }, f.handled ? 'Reopen' : 'Mark handled')));
  main.replaceChildren(h('section.wrap', {}, h('h1', {}, open.length ? `${plural(open.length, 'thing')} ${open.length === 1 ? 'needs' : 'need'} attention` : 'Nothing needs attention'),
    h('p.lead.soft', {}, 'Found by checking the CRM, ERP, email and policies against each other. The amount is the order, deal or invoice involved, not a loss.'), open.map(draw), all.filter(f => f.handled).map(draw)));
}

/* Companies */
async function viewCompanies() {
  const list = await api.companies(), most = Math.max(...list.map(c => c.total));
  const row = c => h('a', { href: '#company-' + c.id }, h('strong.grow', {}, c.name), c.signals ? h('span.flag', {}, plural(c.signals, 'issue')) : '',
    h('span.bars', { role: 'img', 'aria-label': plural(c.total, 'record') }, Object.keys(SYSTEMS).map(s => h('i.' + s, { style: `width:${(c.counts[s] || 0) / most * 100}%` }))), h('span', { style: 'width:2ch;text-align:right' }, c.total));
  const group = (title, kind) => { const rows = list.filter(c => c.kind === kind); return h('div', {}, h('h2', { style: 'margin-bottom:12px' }, title), h('div.list', {}, rows.length ? rows.map(row) : h('p.soft', {}, 'None you can read.'))); };
  main.replaceChildren(h('section.wrap', {}, h('h1', {}, 'Every company, joined across systems'), h('p.lead.soft', {}, 'The bar shows how many records you can read from the CRM, ERP, email and documents.'),
    h('div.two', {}, group('Customers', 'customer'), group('Suppliers', 'supplier'))));
}
const recordRow = r => h('button.' + r.source, { type: 'button', onclick: () => openRecord(r.id) }, h('span.dot'), h('span.grow', {}, h('strong', {}, r.title), h('br'), h('span.soft', {}, `${TYPES[r.type]} ${r.id}`)), h('span.soft', {}, day(r.date)));
async function viewCompany(id) {
  const c = await api.company(id), names = c.aliases.length > 1;
  main.replaceChildren(h('section.band.askband', {}, h('h1', { style: 'margin-bottom:4px' }, c.name), h('p', {}, names ? 'Matched from these names' : `Only one system lists this ${c.kind} by name`),
    h('div.aliases', {}, c.aliases.map(a => h('span', {}, h('strong', {}, a.system + ' '), a.name)), c.domain && h('span', {}, h('strong', {}, 'Email '), '@' + c.domain)),
    h('div.examples', {}, h('button', { onclick: () => { newThread(); send(`What is going on with ${c.name}?`); } }, `Ask what is going on with ${c.name}`))),
  h('section.wrap', {}, h('div.two', {}, h('div', {}, h('h2', { style: 'margin-bottom:12px' }, 'Issues'), c.signals.length ? c.signals.map(f => h('div', { style: 'border-top:1px solid var(--rule);padding:14px 0;display:grid;gap:6px' }, h('h3', {}, f.title), h('p', {}, f.detail), h('div', {}, f.evidence.map(cite)))) : h('p.soft', {}, 'No issues that you can see.')),
    h('div', {}, h('h2', { style: 'margin-bottom:12px' }, 'Timeline'), h('div.list', {}, c.records.map(recordRow))))));
}

/* Sources */
async function viewSources() {
  const list = await api.sources(), status = h('p', { role: 'status' }), results = h('div.list');
  const change = l => !l ? 'Not synced yet' : l.error ? `Failed: ${l.error}` : `Synced ${moment(l.at)}` + (l.added || l.updated || l.removed ? `, ${l.added} added, ${l.updated} changed, ${l.removed} removed` : ', nothing new');
  const title = h('input', { id: 'doc-title', maxlength: 140, required: true }), text = h('textarea', { id: 'doc-text', rows: 7, required: true }), groups = h('select', { id: 'doc-groups' }, h('option', { value: 'team' }, 'My team and leadership'), h('option', { value: 'all' }, 'Everyone'));
  const file = h('input', { id: 'doc-file', type: 'file', accept: '.txt,.md,text/plain,text/markdown', onchange: async () => { const f = file.files[0]; if (!f) return; text.value = await f.text(); title.value ||= f.name.replace(/\.\w+$/, ''); } });
  const find = async q => results.replaceChildren(...(q.trim() ? (await api.search(q)).map(recordRow) : []));
  let timer;
  main.replaceChildren(h('section.wrap', {}, h('div.maphead', {}, h('h1', {}, 'Connected systems'), api.sync && h('button.btn.main', { onclick: async e => { e.target.disabled = true; await api.sync(); await refresh(); viewSources(); } }, 'Sync now')),
    list.map(s => h('div.source.' + s.id, {}, h('span.dot'), h('b', {}, s.label), h('span.soft.when', {}, `${s.format}. ${change(s.last)}`), h('strong', {}, plural(s.records, 'record')))),
    h('div.two', { style: 'margin-top:44px' },
      h('form.form', { onsubmit: async e => { e.preventDefault(); try { const r = await api.addDocument({ title: title.value, text: text.value, groups: groups.value }); status.textContent = `Added as ${r.id} in ${plural(r.sections, 'section')}. You can ask about it now.`; title.value = text.value = file.value = ''; refresh(); } catch (x) { status.textContent = x.message; } } },
        h('h2', {}, 'Add a document'), h('label', {}, 'Text or Markdown file', file), h('label', {}, 'Title', title), h('label', {}, 'Text', text), h('label', {}, 'Who can read it', groups), h('button.btn.main', {}, 'Add document'), status),
      h('div.form', {}, h('h2', {}, 'Search the records'), h('label', {}, 'Words, names or ids', h('input', { id: 'find', type: 'search', oninput: e => { clearTimeout(timer); timer = setTimeout(() => find(e.target.value), 200); } })), results))));
}

/* Quality */
async function viewQuality() {
  const q = await api.quality();
  main.replaceChildren(h('section.wrap', {}, h('h1', {}, 'Does it answer correctly?'), h('p.lead.soft', {}, 'Every test question has known sources and facts that the answer must state. The test runs on the built-in answer engine each time you open this page.'),
    h('div.figures', {}, h('div', {}, h('b', {}, `${q.found}/${q.needed}`), 'needed records found'), h('div', {}, h('b', {}, `${q.answered}/${q.cases.length}`), 'answers with the right facts'), h('div', {}, h('b', {}, q.leaks.length), `access leaks in ${q.checks.toLocaleString('en-US')} checks`)),
    h('div.list', {}, q.cases.map(c => h('div', { style: 'flex-wrap:wrap' }, h('span.grow', { style: 'flex-basis:280px' }, h('strong', {}, c.question), h('br'), h('span.soft', {}, `Asked as ${c.user}. ${plural(c.read, 'record')} read.`)), h('span', {}, c.missing.length ? h('span.flag', {}, 'Missed ' + c.missing.join(', ')) : c.unsaid.length ? h('span.flag', {}, `Didn't say "${c.unsaid.join('", "')}"`) : 'Correct'))))));
}

/* Activity */
async function viewActivity() {
  const say = a => a.action === 'question' ? `Asked "${a.detail.question}" and got ${plural(a.detail.cited.length, 'source')}` : a.action === 'record opened' ? `Opened ${a.detail.id}` : a.action === 'login' || a.action === 'login failed' ? `${a.action === 'login' ? 'Signed in' : 'Failed sign-in'} as ${a.detail.user}` :
    a.detail.finding ? `${a.action[0].toUpperCase() + a.action.slice(1)}: ${a.detail.finding}` : a.action === 'sync' ? 'Synced all systems' : `${a.action[0].toUpperCase() + a.action.slice(1)} (${a.detail.added ?? 0} added, ${a.detail.updated ?? 0} changed)`;
  const rows = await api.activity();
  main.replaceChildren(h('section.wrap', {}, h('h1', {}, 'Who asked and opened what'), h('p.lead.soft', {}, 'The last 100 actions. Only leadership can see this page.'), h('div.list', {}, rows.map(a => h('div', {}, h('span.grow', {}, h('strong', {}, a.name || 'System'), h('br'), say(a)), h('span.soft', {}, moment(a.at)))))));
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

/* Shell */
const VIEWS = { ask: ['Ask', viewAsk], attention: ['Needs attention', viewAttention], companies: ['Companies', viewCompanies], sources: ['Sources', viewSources], quality: ['Quality', viewQuality], activity: ['Activity', viewActivity] };
async function route() {
  const hash = location.hash.slice(1), company = hash.match(/^company-(.+)/)?.[1];
  const name = company ? 'companies' : VIEWS[hash] ? hash : 'ask';
  drawNav(name);
  try { await (company ? viewCompany(decodeURIComponent(company)) : VIEWS[name][1]()); }
  catch (x) { if (x.status === 401) return start(); main.replaceChildren(h('section.wrap', {}, h('h1', {}, 'This page didn\'t load'), h('p.lead', {}, x.message))); }
  const key = hash || 'ask';
  if (key !== lastView) { scrollTo(0, 0); lastView = key; }
}
function drawNav(current) {
  $('nav').replaceChildren(...Object.entries(VIEWS).filter(([k]) => k !== 'activity' || (mode === 'server' && me.user.groups.includes('exec'))).map(([k, [label]]) => h('a', { href: '#' + k, 'aria-current': k === current ? 'page' : null }, label, k === 'attention' && me.openFindings ? h('b', {}, me.openFindings) : '')));
}
async function refresh() { me = await api.me(); drawNav(Object.keys(VIEWS).find(k => k === location.hash.slice(1)) || 'ask'); }

async function start() {
  try { me = await api.me(); } catch (x) { if (x.status === 401) return showLogin(); throw x; }
  $('top').hidden = $('foot').hidden = false;
  $('who').replaceChildren(...(mode === 'static'
    ? [h('select', { id: 'person', 'aria-label': 'View as', onchange: async e => { api.switchUser(e.target.value); newThread(); await refresh(); if (location.hash.startsWith('#company-')) location.hash = 'companies'; else route(); } }, me.users.map(u => h('option', { value: u.id, selected: u.id === me.user.id }, `${u.name}, ${u.title.toLowerCase()}`)))]
    : [h('span', {}, me.user.name), h('button', { onclick: async () => { await api.logout(); newThread(); location.hash = ''; showLogin(); } }, 'Sign out')]));
  $('foot').textContent = `${me.company} and all its people, records and figures are made up for this demo. The demo's date is ${day(me.asOf)}.` + (mode === 'static' ? ' This page runs the whole demo in your browser. Switch person at the top to see how access changes the answers.' : '');
  route();
}
async function showLogin() {
  $('top').hidden = $('foot').hidden = true;
  const info = await api.people(), error = h('p', { role: 'alert' });
  const user = h('select', { id: 'login-user' }, info.users.map(u => h('option', { value: u.id }, `${u.name}, ${u.title.toLowerCase()}`))), password = h('input', { id: 'login-password', type: 'password', autocomplete: 'current-password', required: true });
  main.replaceChildren(h('section.band.login', {}, h('h1', {}, 'Throughline'), h('p', {}, `The company brain for ${info.company}`), h('form.form', { onsubmit: async e => { e.preventDefault(); try { await api.login(user.value, password.value); newThread(); start(); } catch (x) { error.textContent = x.message; } } }, h('label', {}, 'Person', user), h('label', {}, 'Password', password), h('button.btn.main', {}, 'Sign in'), error)));
}
addEventListener('hashchange', route);
addEventListener('claude-ready', () => { if (me) refresh(); });
start().catch(x => { main.replaceChildren(h('p.wait', { role: 'alert' }, 'The app could not start. ' + x.message)); });
