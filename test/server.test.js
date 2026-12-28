import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { createApp } from '../server/app.js';
import { claudeModel } from '../server/model.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-')), dataDir = path.join(tmp, 'data');
fs.cpSync(new URL('../data', import.meta.url), dataDir, { recursive: true });

// Stands in for the Claude API: asks for one tool, then answers from its result.
const calls = [];
const fake = http.createServer(async (req, res) => {
  let b = ''; for await (const p of req) b += p;
  const body = JSON.parse(b); calls.push(body);
  const second = body.messages.at(-1).content?.[0]?.type === 'tool_result';
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (type, d) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
  send('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  if (second) {
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    for (const t of ['You have ', '25 days [[DOC-14.1]] ', '[[DOC-11.1]].']) send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: t } });
  } else {
    send('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 't1', name: 'get_record', input: {} } });
    send('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"id":"DOC-14.1"}' } });
  }
  send('content_block_stop', { index: 0 });
  send('message_delta', { delta: { stop_reason: second ? 'end_turn' : 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } });
  send('message_stop', {}); res.end();
});

// Each run works in its own schemas and removes them, so it can share a database with a live copy.
const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL, run = 'test_' + crypto.randomBytes(5).toString('hex');
if (!databaseUrl) throw new Error('Set TEST_DATABASE_URL to a Postgres database. The tests create and drop their own schemas in it.');
let app, base, withClaude, claudeBase;
const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${s.address().port}`)));
before(async () => {
  app = await createApp({ databaseUrl, schema: run + '_a', dataDir, ingestToken: 'secret' }); base = await listen(app.server);
  const url = await listen(fake);
  withClaude = await createApp({ databaseUrl, schema: run + '_b', dataDir, model: claudeModel({ client: new Anthropic({ apiKey: 'test', baseURL: url }) }) }); claudeBase = await listen(withClaude.server);
});
after(async () => {
  for (const a of [app, withClaude]) if (a) { await a.db.all(`DROP SCHEMA "${a.db.schema}" CASCADE`); await a.close(); }
  fake.closeAllConnections(); fake.close(); fs.rmSync(tmp, { recursive: true });
});

const call = (b, p, { method = 'GET', body, cookie = '', headers = {} } = {}) => fetch(b + p, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body && JSON.stringify(body) });
const cookies = new Map();   // sign-in is rate limited, so each person signs in once
const signIn = async (user, b = base) => { const key = b + user; if (!cookies.has(key)) { const r = await call(b, '/api/login', { method: 'POST', body: { user, password: 'kestrel-demo' } }); assert.equal(r.status, 200); cookies.set(key, r.headers.get('set-cookie').split(';')[0]); } return cookies.get(key); };
const askIt = async (b, cookie, body) => (await (await call(b, '/api/ask', { method: 'POST', body, cookie })).text()).trim().split('\n').map(JSON.parse);

test('nothing is readable without signing in', async () => {
  for (const p of ['/api/me', '/api/findings', '/api/records/SO-2051', '/api/sources', '/api/activity']) assert.equal((await call(base, p)).status, 401);
  assert.equal((await call(base, '/api/login', { method: 'POST', body: { user: 'maya', password: 'no' } })).status, 401);
});

test('files outside the public folders are not served', async () => {
  for (const p of ['/data/crm.json', '/core/..%2fdata/crm.json', '/..%2fpackage.json', '/var/throughline.db', '/core/%2e%2e/server/app.js']) assert.equal((await call(base, p)).status, 404, p);
  assert.equal((await call(base, '/')).status, 200);
});

test('each person sees their own records only', async () => {
  const tom = await signIn('tom'), maya = await signIn('maya');
  assert.equal((await call(base, '/api/records/INV-3251', { cookie: tom })).status, 404);
  assert.equal((await call(base, '/api/records/INV-3251', { cookie: maya })).status, 200);
  assert.equal((await call(base, '/api/activity', { cookie: tom })).status, 403);
});

test('questions stream, are stored, and stay private to the person', async () => {
  const maya = await signIn('maya'), tom = await signIn('tom');
  const e = await askIt(base, maya, { question: 'Can we sign the Castellan deal in January?' });
  assert.deepEqual([e[0].type, e[1].type, e.at(-2).mode], ['conversation', 'evidence', 'saved']);
  const more = await askIt(base, maya, { question: 'Who approves it?', conversation: e[0].id });
  assert.ok(more.at(-2).records.some(r => r.id === 'DOC-01.1'));
  assert.equal((await (await call(base, '/api/conversations/' + e[0].id, { cookie: maya })).json()).messages.length, 4);
  assert.equal((await call(base, '/api/conversations/' + e[0].id, { cookie: tom })).status, 404);
  assert.equal((await call(base, '/api/ask', { method: 'POST', cookie: tom, body: { question: 'x', conversation: e[0].id } })).status, 404);
});

test('a change in a source system reaches the answers after a sync', async () => {
  const maya = await signIn('maya'), f = path.join(dataDir, 'erp/inventory.csv');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('component,8,20', 'component,30,20'));
  const erp = (await (await call(base, '/api/sync', { method: 'POST', body: {}, cookie: maya })).json()).find(s => s.id === 'erp');
  assert.deepEqual([erp.last.added, erp.last.updated, erp.last.removed], [0, 1, 0]);
  assert.ok(!(await (await call(base, '/api/findings', { cookie: maya })).json()).some(x => x.id === 'shortage:SO-2051'));
});

test('an uploaded document is searchable at once, keeps its permissions and survives a sync', async () => {
  const dev = await signIn('dev'), tom = await signIn('tom');
  assert.equal((await call(base, '/api/documents', { method: 'POST', cookie: dev, body: { title: 'Zebra insurance', text: '## Cover\nThe zebra policy covers floods.', groups: 'team' } })).status, 200);
  await call(base, '/api/sync', { method: 'POST', body: {}, cookie: dev });
  const find = async c => (await (await call(base, '/api/search?q=zebra+floods', { cookie: c })).json()).length;
  assert.deepEqual([await find(dev), await find(tom)], [1, 0]);
});

test('ingest needs the token and refuses broken rows without damage', async () => {
  const send = (rows, t = 'secret') => call(base, '/api/ingest', { method: 'POST', body: { system: 'crm', kind: 'deals', rows }, headers: { authorization: 'Bearer ' + t } });
  assert.equal((await send([], 'wrong!')).status, 401);
  assert.equal((await send([{ id: 'D-900', account: 'NOPE' }])).status, 400);
  assert.equal((await send([{ id: 'D-900', account: 'ACC-07', name: 'Linden spare pump', stage: 'Won', amount: 4950, discount_pct: 0, close_date: '2026-12-01', erp_order: '', promised_delivery: '', note: '' }])).status, 200);
  const maya = await signIn('maya');
  assert.ok((await (await call(base, '/api/findings', { cookie: maya })).json()).some(f => f.id === 'handoff:D-900'));
});

test('data survives a restart, two servers can start at once, and rows stay unique', async () => {
  const [x, y] = await Promise.all([0, 1].map(() => createApp({ databaseUrl, schema: run + '_a', dataDir })));
  assert.ok(x.brain.records.some(r => r.title === 'Zebra insurance: Cover') && y.brain.record({ groups: ['exec'] }, 'D-900'));
  const { rows, ids } = await x.db.get('SELECT count(*) AS rows, count(DISTINCT (system, kind, id)) AS ids FROM {source_rows}');
  assert.equal(rows, ids);
  await Promise.all([x.close(), y.close()]);
});

test('a scheduled sync leaves the database alone when no file changed', async () => {
  const runs = async () => (await app.db.get('SELECT count(*) AS n FROM {sync_runs}')).n, before = await runs();
  await app.sync(null, { onlyIfChanged: true });
  assert.equal(await runs(), before);
});

test('the dashboard counts only what the person can read', async () => {
  const get = async who => (await call(base, '/api/overview', { cookie: await signIn(who) })).json();
  const [maya, tom, ines] = await Promise.all(['maya', 'tom', 'ines'].map(get));
  assert.equal(maya.unpaid.total, 196800);
  assert.ok(!('unpaid' in tom) && !JSON.stringify(tom).includes('INV-'));
  assert.ok(!('pipeline' in ines) && !JSON.stringify(ines).includes('D-1'));
  assert.equal((await call(base, '/api/overview')).status, 401);
});

test('a question can be limited to chosen systems', async () => {
  const maya = await signIn('maya');
  const e = await askIt(base, maya, { question: 'What is the late delivery charge for Brightwater?', sources: ['docs'] });
  assert.ok(e.at(-2).records.length && e.at(-2).records.every(r => r.source === 'docs'));
  assert.equal((await call(base, '/api/ask', { method: 'POST', cookie: maya, body: { question: 'x', sources: ['payroll'] } })).status, 400);
});

test('saved answers stay private, and a shared one reaches only people who can read its sources', async () => {
  const maya = await signIn('maya'), tom = await signIn('tom'), dev = await signIn('dev');
  const keep = async question => { const m = (await askIt(base, maya, { question })).at(-1).message; assert.equal((await call(base, '/api/saved', { method: 'POST', cookie: tom, body: { message: m } })).status, 404); return (await (await call(base, '/api/saved', { method: 'POST', cookie: maya, body: { message: m } })).json())[0]; };
  const secret = await keep('Who owes us money and is overdue?');
  const list = async c => (await (await call(base, '/api/saved', { cookie: c })).json()).map(a => a.id);
  assert.deepEqual([await list(tom), await list(dev)], [[], []]);
  assert.equal((await call(base, '/api/saved/' + secret.id, { method: 'POST', cookie: tom, body: { shared: true } })).status, 404);
  await call(base, '/api/saved/' + secret.id, { method: 'POST', cookie: maya, body: { shared: true } });
  assert.deepEqual(await list(tom), []);
  const open = await keep('How many leave days can I carry over?');
  await call(base, '/api/saved/' + open.id, { method: 'POST', cookie: maya, body: { shared: true } });
  const readable = (await Promise.all([...open.content.matchAll(/\[\[([^\]]+)/g)].map(m => call(base, '/api/records/' + m[1], { cookie: tom })))).every(r => r.status === 200);
  assert.ok(readable && (await list(tom)).includes(open.id));
  assert.equal((await call(base, '/api/saved/' + open.id, { method: 'DELETE', cookie: tom })).status, 404);
  assert.equal((await call(base, '/api/saved/' + open.id, { method: 'DELETE', cookie: maya })).status, 200);
});

test('leadership can add a colleague, who gets only their teams, and can turn access off', async () => {
  const maya = await signIn('maya'), tom = await signIn('tom'), person = { name: 'Zoë Park', title: 'Buyer', groups: ['ops'], password: 'first-password' };
  assert.equal((await call(base, '/api/team', { cookie: tom })).status, 403);
  assert.equal((await call(base, '/api/team', { method: 'POST', cookie: tom, body: person })).status, 403);
  assert.equal((await call(base, '/api/team', { method: 'POST', cookie: maya, body: { ...person, groups: ['root'] } })).status, 400);
  const team = await (await call(base, '/api/team', { method: 'POST', cookie: maya, body: person })).json(), zoe = team.at(-1);
  assert.deepEqual([zoe.name, zoe.groups, team[0].id], ['Zoë Park', ['ops'], 'maya']);
  const login = password => call(base, '/api/login', { method: 'POST', body: { user: zoe.id, password } });
  const cookie = (await login(person.password)).headers.get('set-cookie').split(';')[0];
  assert.equal((await call(base, '/api/records/INV-3251', { cookie })).status, 404);
  assert.equal((await call(base, '/api/password', { method: 'POST', cookie, body: { current: 'wrong', next: 'second-password' } })).status, 400);
  assert.equal((await call(base, '/api/password', { method: 'POST', cookie, body: { current: person.password, next: 'second-password' } })).status, 200);
  assert.equal((await login(person.password)).status, 401);
  await call(base, '/api/team/' + zoe.id, { method: 'POST', cookie: maya, body: { disabled: true } });
  assert.equal((await call(base, '/api/me', { cookie })).status, 401);
  assert.equal((await login('second-password')).status, 401);
  assert.equal((await call(base, '/api/team/tom', { method: 'POST', cookie: maya, body: { disabled: true } })).status, 400);
});

test('handling a finding is saved and logged', async () => {
  const maya = await signIn('maya');
  const r = await (await call(base, '/api/findings', { method: 'POST', cookie: maya, body: { id: 'fraud:EM-09', handled: true } })).json();
  assert.equal(r.find(f => f.id === 'fraud:EM-09').handled.by, 'Maya Okafor');
  assert.ok((await (await call(base, '/api/activity', { cookie: maya })).json()).some(a => a.action === 'finding handled'));
});

test('the Claude SDK path runs a tool, streams, and drops a citation the model invented', async () => {
  const ines = await signIn('ines', claudeBase);
  const e = await askIt(claudeBase, ines, { question: 'What is our stock of MV-75?' });
  assert.ok(e.some(x => x.type === 'step') && e.filter(x => x.type === 'text').length === 3);
  const d = e.at(-2);
  assert.deepEqual([d.mode, d.cited, d.rejected], ['claude', ['DOC-14.1'], ['DOC-11.1']]);
  assert.equal(calls[0].model, 'claude-opus-5-6');
  assert.ok(!JSON.stringify(calls).includes('$84,000'));
});

test('the public demo has no passwords, starts over each day, and its copies see each other\'s changes', async () => {
  const options = { databaseUrl, schema: run + '_c', dataDir, openDemo: true, address: () => '1' };
  const one = await createApp(options), two = await createApp(options);
  try {
    const [a, b] = [await listen(one.server), await listen(two.server)];
    const post = (base, path, body, cookie = '') => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
    const enter = async (base, user) => (await post(base, '/api/demo', { user })).headers.get('set-cookie').split(';')[0];
    assert.equal((await post(a, '/api/login', { user: 'maya', password: 'kestrel-demo' })).status, 403);
    assert.equal((await post(a, '/api/demo', { user: 'nobody' })).status, 404);
    assert.equal((await fetch(a + '/api/me')).status, 401);
    const maya = await enter(a, 'maya'), find = async () => (await (await fetch(b + '/api/search?q=zeppelin', { headers: { cookie: maya } })).json()).some(r => r.title.includes('Zeppelin') || r.body?.includes('zeppelin'));
    assert.equal(await find(), false);
    assert.equal((await post(a, '/api/documents', { title: 'Zeppelin policy', text: 'Every zeppelin needs a pump.', groups: 'all' }, maya)).status, 200);
    assert.equal(await find(), true);
    await one.db.all("UPDATE {audit} SET at = at - interval '1 day'");
    await enter(b, 'tom');
    assert.equal(await find(), false);
    assert.equal((await one.db.get("SELECT count(*) FROM {audit} WHERE action = 'demo reset'")).count, 1);
  } finally { await one.db.all(`DROP SCHEMA "${one.db.schema}" CASCADE`); await one.close(); await two.close(); }
});
test('a normal server has no way in without a password', async () => {
  assert.equal((await fetch(base + '/api/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"user":"maya"}' })).status, 404);
});
