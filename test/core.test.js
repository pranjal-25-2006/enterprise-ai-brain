import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { connectors, loadCompany, parseCsv } from '../server/connectors/files.js';
import { createBrain, canRead } from '../core/brain.js';
import { ask, checkCitations } from '../core/ask.js';
import { evaluate } from '../core/quality.js';
import { nameScore } from '../core/entities.js';

const dir = new URL('../data', import.meta.url).pathname;
const load = () => { const raw = { company: loadCompany(dir) }; for (const [k, c] of Object.entries(connectors(dir))) raw[k] = c.pull(); return raw; };
const raw = load(), brain = createBrain(raw), users = Object.fromEntries(raw.company.users.map(u => [u.id, u]));
const golden = JSON.parse(fs.readFileSync(dir + '/quality.json')), saved = JSON.parse(fs.readFileSync(dir + '/examples.json'));
const last = async o => { let e; for await (e of ask({ brain, company: raw.company, ...o })); return e; };

test('company names from different systems are matched', () => {
  assert.equal(nameScore('Brightwater Utilities', 'BRIGHTWATER UTIL. LTD'), 1);
  assert.equal(nameScore('Castellan Chemicals', 'CORVANE SEALING LLC'), 0);
  assert.equal(brain.companies.length, raw.crm.accounts.length + raw.erp.suppliers.length);
});

test('csv parser handles quotes and commas', () => assert.deepEqual(parseCsv('a,b\n"x, ""y""",2\n'), [{ a: 'x, "y"', b: 2 }]));

test('findings carry the right figures', () => {
  const f = id => brain.signals.find(s => s.id === id);
  assert.match(f('shortage:SO-2051').title, /15 days/);
  assert.match(f('shortage:SO-2051').detail, /\$7,056/);
  assert.equal(f('price:INV-3288').amount, 2500);
  assert.match(f('overdue:INV-3251').detail, /74 days/);
  assert.ok(f('fraud:EM-09'));
  assert.equal(brain.signals.length, 10);
});

test('findings go away when the cause is fixed', () => {
  const fixed = load();
  fixed.crm.deals.find(d => d.id === 'D-118').discount_pct = 12;
  fixed.erp.inventory.find(p => p.sku === 'SK-90').on_hand = 20;
  const ids = createBrain(fixed).signals.map(s => s.id);
  assert.ok(!ids.includes('discount:D-118') && !ids.includes('shortage:SO-2051'));
});

test('retrieval finds the known evidence, answers state the facts, and nothing leaks', () => {
  const q = evaluate(brain, raw.company.users, golden);
  assert.equal(q.leaks.length, 0);
  assert.ok(q.found / q.needed >= 0.95, `${q.found} of ${q.needed}`);
  assert.ok(q.answered / q.cases.length >= 0.95, `${q.answered} of ${q.cases.length}`);
});

test('without a model, every answer is written from records the person can read', async () => {
  for (const user of raw.company.users) for (const g of golden) {
    const e = await last({ user, question: g.question });
    assert.equal(e.mode, 'built-in');
    assert.deepEqual(e.rejected, []);
    for (const id of e.cited) assert.ok(canRead(user, brain.records.find(r => r.id === id)));
  }
});

test('without a model, it says when it does not know', async () => {
  const say = async (user, question) => (await last({ user: users[user], question })).text;
  assert.match(await say('dev', 'What is our tax rate?'), /can't find/);
  assert.match(await say('tom', 'What does Castellan owe us?'), /can't see any invoices/);
  assert.ok(!(await say('tom', 'What is the salary range for account executives?')).includes('84,000'));
});

test('without a model, fields, lists, totals and rules are answered directly', async () => {
  const cases = [
    ['tom', 'Who is the contact at Brightwater?', /^The contact at Brightwater Utilities is Helen Marsh/],
    ['tom', "What's my total pipeline?", /\$916,000/],
    ['maya', 'Which deals are worth more than $100k?', /Castellan line upgrade.*Aldine clean room/s],
    ['dev', 'What is the biggest invoice?', /^The largest is INV-3251/],
    ['dev', 'How many invoices are late?', /^2 overdue invoices/],
    ['ines', 'Which orders need KX-400?', /^SO-2051 .*SO-2058/],
    ['ines', 'What is the earliest promised order?', /^The earliest is SO-2060/],
    ['maya', 'Who approves a 15% discount?', /^From 12% to 20% needs written approval from the finance director/],
    ['maya', 'What will the late Brightwater order cost us?', /\$7,056/],
    ['tom', 'Which service plans expire next year?', /Tarn Valley Dairy.*Norvale|Norvale.*Tarn Valley Dairy/s],
    ['tom', 'When does the Brigthwater service plan end?', /30 June 2027/]
  ];
  for (const [user, question, want] of cases) assert.match((await last({ user: users[user], question })).text, want, question);
});

test('without a model, a suspected fraud email is never quoted as the answer', async () => {
  const flagged = brain.records.find(r => r.id === 'EM-09');
  for (const question of ['Should I pay the new Halden Seals bank account?', 'What are the new bank details for Halden Seals?', 'Did Halden really change banks?']) {
    const { text } = await last({ user: users.dev, question });
    assert.match(text, /pretends to be Halden Seals/, question);
    assert.ok(!text.includes(`${flagged.fields.from.replace(/ <.*/, '')} wrote on`), question);
  }
});

test('restricted files stay restricted', () => {
  assert.equal(brain.record(users.tom, 'DOC-11.1'), null);
  assert.equal(brain.record(users.tom, 'INV-3251'), null);
  assert.ok(brain.record(users.maya, 'DOC-11.1'));
  for (const u of raw.company.users) for (const s of brain.signalsFor(u)) for (const id of s.evidence) assert.ok(canRead(u, brain.records.find(r => r.id === id)));
});

test('every saved example cites only records its person can read and that were retrieved', async () => {
  for (const s of saved) {
    const e = await last({ user: users[s.user], question: s.question, saved });
    assert.equal(e.mode, 'saved');
    assert.deepEqual(e.rejected, [], s.question);
    assert.ok(e.cited.length >= 3);
  }
});

test('a made-up citation is removed', () => {
  const c = checkCitations('Yes [[SO-2051]] and [[SO-9999]].', new Set(['SO-2051']));
  assert.deepEqual([c.cited, c.rejected], [['SO-2051'], ['SO-9999']]);
  assert.ok(!c.text.includes('9999'));
});

test('tools obey permissions and their records become citable', async () => {
  const seen = [];
  const model = async ({ tools }) => {
    const t = n => tools.find(x => x.name === n);
    seen.push(t('get_record').run({ id: 'INV-3251' }), t('list_records').run({ type: 'invoice' }), t('get_record').run({ id: 'DOC-14.1' }));
    return 'Leave is 25 days [[DOC-14.1]] and [[INV-3251]].';
  };
  const e = await last({ user: users.tom, question: 'What is our stock of MV-75?', model });
  assert.ok(!seen[0].includes('86,400') && seen[1].startsWith('count: 0'));
  assert.deepEqual([e.mode, e.cited, e.rejected], ['claude', ['DOC-14.1'], ['INV-3251']]);
});

test('a failing model falls back to the built-in answers', async () => {
  const e = await last({ user: users.dev, question: 'Who owes us money and is overdue?', model: async () => { throw new Error('x'); } });
  assert.equal(e.mode, 'built-in');
  assert.match(e.text, /\$105,300/);
  assert.ok(e.note);
});

test('a follow-up keeps its topic, and a new subject drops it', async () => {
  const history = [{ role: 'user', content: 'Will Brightwater get their pumps on time, and what can we do about it?' }, { role: 'assistant', content: '...' }];
  const say = async question => (await last({ user: users.maya, question, history })).text;
  assert.match(await say('Who is their contact?'), /Helen Marsh/);
  assert.ok(!(await say('What does Magnor supply?')).includes('Brightwater'));
});
