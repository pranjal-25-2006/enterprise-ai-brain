import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb, audit, sha } from './db.js';
import { KINDS, loadRaw, pullAll, store, syncAll } from './sync.js';
import { connectors as fileConnectors, loadCompany } from './connectors/files.js';
import { seedUsers, hashPassword, checkPassword, login, openSession, logout, currentUser, cookie, limiter } from './auth.js';
import { createBrain } from '../core/brain.js';
import { ask } from '../core/ask.js';
import { evaluate } from '../core/quality.js';
import { overview, suggestions, access, canSee, restsOn, SYSTEMS, TEAMS } from '../core/overview.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };
const fail = (status, message) => Object.assign(new Error(message), { status });

export async function createApp({ databaseUrl, schema, dataDir = path.join(ROOT, 'data'), model = null, password = 'kestrel-demo', ingestToken = '', secureCookie = false, openDemo = false, address = req => req.socket.remoteAddress } = {}) {
  const db = await openDb(databaseUrl, schema), company = loadCompany(dataDir), connectors = fileConnectors(dataDir);
  const json = f => JSON.parse(fs.readFileSync(path.join(dataDir, f), 'utf8'));
  const saved = json('examples.json'), golden = json('quality.json');
  await seedUsers(db, company.users, password);

  // Changes to the records run one at a time, so the search index always matches the database.
  let brain, stamp, lastPull = '', queue = Promise.resolve();
  const oneAtATime = work => { const run = queue.then(work); queue = run.catch(() => {}); return run; };
  const sync = (userId, { onlyIfChanged = false } = {}) => oneAtATime(async () => {
    const pulled = pullAll(connectors), print = sha(JSON.stringify(pulled));
    if (onlyIfChanged && print === lastPull) return;
    const results = await syncAll(db, pulled);
    brain = createBrain(await loadRaw(db, company));
    await audit(db, userId, 'sync', results);
    lastPull = results.some(r => r.error) ? '' : print;
    stamp = await version();
  });

  // The open demo has no passwords, starts over each day (UTC), and may run as several copies of this server at once.
  const version = async () => openDemo ? JSON.stringify(await db.get('SELECT count(*), max(updated_at) FROM {source_rows}')) : '';
  const keepUp = async () => { if (await version() !== stamp) await oneAtATime(async () => { const v = await version(); if (v !== stamp) { brain = createBrain(await loadRaw(db, company)); stamp = v; } }); };
  const startDay = async () => {
    const started = t => t.get("SELECT 1 FROM {audit} WHERE action = 'demo reset' AND at >= date_trunc('day', now(), 'UTC')");
    if (await started(db)) return;
    const mine = await db.transaction(async t => {
      await t.all("SELECT pg_advisory_xact_lock(hashtext('throughline day'))");
      if (await started(t)) return false;
      for (const table of ['conversations', 'saved_answers', 'finding_state', 'audit', 'sync_runs']) await t.all(`DELETE FROM {${table}}`);
      await t.all("DELETE FROM {source_rows} WHERE origin <> 'pull'");
      await t.all('DELETE FROM {users} WHERE NOT (id = ANY($1))', company.users.map(u => u.id));
      await audit(t, null, 'demo reset', {});
      return true;
    });
    if (mine) await sync(null);
  };
  if (openDemo) { await startDay(); if (!brain) await keepUp(); } else await sync(null);

  const loginLimit = limiter(10, 60e3), askLimit = limiter(20, 60e3), changeLimit = limiter(60, 60e3);
  const exec = user => { if (!user.groups.includes('exec')) throw fail(403, 'Only leadership can do this.'); };

  const findings = async user => {
    const state = new Map((await db.all('SELECT f.finding_id, f.status, f.at, u.name FROM {finding_state} f JOIN {users} u ON u.id = f.user_id')).map(s => [s.finding_id, s]));
    return brain.signalsFor(user).map(s => { const x = state.get(s.id); return { ...s, handled: x?.status === 'handled' ? { by: x.name, at: x.at } : null }; });
  };
  const sources = async () => {
    const last = new Map((await db.all('SELECT DISTINCT ON (system) system, at, added, updated, removed, error FROM {sync_runs} ORDER BY system, id DESC')).map(r => [r.system, r]));
    return Object.entries(connectors).map(([id, c]) => ({ id, label: c.label, format: c.format, records: brain.records.filter(r => r.source === id).length, last: last.get(id) }));
  };
  const conversation = async (user, id) => {
    const c = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) && await db.get('SELECT id, title, updated_at FROM {conversations} WHERE id = $1 AND user_id = $2', id, user.id);
    if (!c) throw fail(404, 'Conversation not found.');
    return { ...c, messages: await db.all('SELECT id, role, content, meta FROM {messages} WHERE conversation_id = $1 ORDER BY id', id) };
  };

  const signIn = (res, token) => { res.setHeader('Set-Cookie', cookie(token, secureCookie)); return { ok: true }; };
  const noPasswords = () => { if (openDemo) throw fail(403, 'Passwords are turned off in the public demo.'); };

  // [method, pattern, handler, isPublic]
  const routes = [
    ['GET', /^\/api\/health$/, () => ({ ok: true, records: brain.records.length }), true],
    ['GET', /^\/api\/login$/, async () => (openDemo ? { open: true, company: company.name, users: company.users.map(({ id, name, title }) => ({ id, name, title })) }
      : { company: company.name, users: demoFirst(await db.all('SELECT id, name, title FROM {users} WHERE NOT disabled ORDER BY added, id')) }), true],
    ['POST', /^\/api\/login$/, async ({ body, req, res }) => {
      noPasswords();
      if (!loginLimit(address(req))) throw fail(429, 'Too many tries. Wait a minute.');
      const token = await login(db, String(body.user || ''), String(body.password || ''));
      await audit(db, null, token ? 'login' : 'login failed', { user: String(body.user || '').slice(0, 60) });
      if (!token) throw fail(401, 'Wrong name or password.');
      return signIn(res, token);
    }, true],
    ['POST', /^\/api\/demo$/, async ({ body, req, res }) => {
      if (!openDemo) throw fail(404, 'No such endpoint.');
      if (!loginLimit(address(req))) throw fail(429, 'Too many tries. Wait a minute.');
      const person = company.users.find(u => u.id === body.user) || missing();
      await startDay();
      await audit(db, null, 'login', { user: person.id });
      return signIn(res, await openSession(db, person.id));
    }, true],
    ['POST', /^\/api\/logout$/, async ({ req, res }) => { await logout(db, req); res.setHeader('Set-Cookie', cookie('', secureCookie)); return { ok: true }; }],
    ['POST', /^\/api\/ingest$/, ({ req, body }) => {
      const given = Buffer.from((req.headers.authorization || '').replace(/^Bearer /, '')), want = Buffer.from(ingestToken);
      if (!ingestToken || given.length !== want.length || !crypto.timingSafeEqual(given, want)) throw fail(401, 'Bad or missing ingest token.');
      const { system, kind, rows } = body;
      if (!Object.hasOwn(KINDS, system) || !Object.hasOwn(KINDS[system], kind) || !Array.isArray(rows)) throw fail(400, 'Send { system, kind, rows }.');
      return ingest(system, { [kind]: rows }, 'api', null);
    }, true],

    ['GET', /^\/api\/me$/, async ({ user }) => ({
      mode: 'server', open: openDemo, claude: Boolean(model), company: company.name, asOf: brain.asOf, user, counts: brain.counts(user), examples: suggestions(user, company.users, saved, golden),
      openFindings: (await findings(user)).filter(f => !f.handled).length
    })],
    ['GET', /^\/api\/overview$/, async ({ user }) => overview(brain, user, await findings(user))],
    ['GET', /^\/api\/findings$/, ({ user }) => findings(user)],
    ['POST', /^\/api\/findings$/, async ({ user, body }) => {
      const s = (await findings(user)).find(x => x.id === body.id);
      if (!s) throw fail(404, 'Finding not found.');
      await db.all('INSERT INTO {finding_state} (finding_id, status, user_id) VALUES ($1, $2, $3) ON CONFLICT (finding_id) DO UPDATE SET status = excluded.status, user_id = excluded.user_id, at = now()', s.id, body.handled ? 'handled' : 'open', user.id);
      await audit(db, user.id, body.handled ? 'finding handled' : 'finding reopened', { finding: s.title });
      return findings(user);
    }],
    ['GET', /^\/api\/companies$/, ({ user }) => brain.companyList(user)],
    ['GET', /^\/api\/companies\/([^/]+)$/, ({ user, args }) => brain.company(user, args[0]) || missing()],
    ['GET', /^\/api\/records\/([^/]+)$/, async ({ user, args }) => {
      const r = brain.record(user, args[0]) || missing();
      await audit(db, user.id, 'record opened', { id: r.id });
      return r;
    }],
    ['GET', /^\/api\/search$/, ({ user, url }) => brain.search(user, (url.searchParams.get('q') || '').slice(0, 300), { limit: 12 }).map(h => ({ ...h.record, score: h.score }))],
    ['GET', /^\/api\/sources$/, () => sources()],
    ['POST', /^\/api\/sync$/, async ({ user }) => { await sync(user.id); return sources(); }],
    ['POST', /^\/api\/documents$/, async ({ user, body }) => {
      const title = String(body.title || '').replaceAll('\0', '').trim().slice(0, 140), text = String(body.text || '').replaceAll('\0', '').trim();
      if (!title || !text) throw fail(400, 'Add a title and some text.');
      if (text.length > 200000) throw fail(413, 'That document is too long. The limit is 200,000 characters.');
      if (openDemo && (await db.get("SELECT count(*) FROM {source_rows} WHERE origin <> 'pull'")).count >= 100) throw fail(429, 'The demo has taken all the documents it can today. It starts over tomorrow.');
      const groups = body.groups === 'all' ? 'all' : user.groups[0];
      const id = 'DOC-' + crypto.randomInt(100000, 1000000);
      await ingest('docs', { documents: [{ meta: { id, title, date: company.asOf, groups, status: 'current' }, body: text }] }, 'upload', user.id);
      return { id, sections: brain.records.filter(r => r.fields.document === id).length };
    }],
    ['GET', /^\/api\/quality$/, () => evaluate(brain, company.users, golden)],
    ['GET', /^\/api\/activity$/, async ({ user }) => {
      exec(user);
      return db.all('SELECT a.at, a.action, a.detail, u.name FROM {audit} a LEFT JOIN {users} u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 100');
    }],
    ['GET', /^\/api\/conversations$/, ({ user }) => db.all('SELECT id, title, updated_at FROM {conversations} WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 30', user.id)],
    ['GET', /^\/api\/conversations\/([\w-]+)$/, ({ user, args }) => conversation(user, args[0])],
    ['DELETE', /^\/api\/conversations\/([\w-]+)$/, async ({ user, args }) => { await conversation(user, args[0]); await db.all('DELETE FROM {conversations} WHERE id = $1', args[0]); return { ok: true }; }],

    // Saved answers are copied from the stored conversation, so nobody can save words the engine never wrote.
    ['GET', /^\/api\/saved$/, ({ user }) => savedFor(user)],
    ['POST', /^\/api\/saved$/, async ({ user, body }) => {
      const a = Number.isSafeInteger(body.message) && await db.get("SELECT m.id, m.conversation_id, m.content, m.meta FROM {messages} m JOIN {conversations} c ON c.id = m.conversation_id WHERE m.id = $1 AND c.user_id = $2 AND m.role = 'assistant'", body.message, user.id) || missing();
      const q = await db.get("SELECT content FROM {messages} WHERE conversation_id = $1 AND id < $2 AND role = 'user' ORDER BY id DESC LIMIT 1", a.conversation_id, a.id);
      await db.all('INSERT INTO {saved_answers} (id, user_id, question, content, meta, read) VALUES ($1, $2, $3, $4, $5, $6)', crypto.randomUUID(), user.id, q.content, a.content, JSON.stringify({ mode: a.meta.mode }), restsOn(a.meta));
      await audit(db, user.id, 'answer saved', { question: q.content.slice(0, 200) });
      return savedFor(user);
    }],
    ['POST', /^\/api\/saved\/([0-9a-f-]{36})$/, async ({ user, args, body }) => {
      const row = await db.get('UPDATE {saved_answers} SET shared = $3 WHERE id = $1 AND user_id = $2 RETURNING question', args[0], user.id, body.shared === true) || missing();
      await audit(db, user.id, body.shared === true ? 'answer shared' : 'answer unshared', { question: row.question.slice(0, 200) });
      return savedFor(user);
    }],
    ['DELETE', /^\/api\/saved\/([0-9a-f-]{36})$/, async ({ user, args }) => { await db.get('DELETE FROM {saved_answers} WHERE id = $1 AND user_id = $2 RETURNING id', args[0], user.id) || missing(); return savedFor(user); }],

    ['GET', /^\/api\/team$/, ({ user }) => { exec(user); return team(); }],
    ['POST', /^\/api\/team$/, async ({ user, body }) => {
      exec(user);
      const name = String(body.name || '').replaceAll('\0', '').trim().slice(0, 80), title = String(body.title || '').replaceAll('\0', '').trim().slice(0, 80), pass = String(body.password || ''), groups = [...new Set([body.groups].flat())];
      if (!name || !title) throw fail(400, 'Add a name and a job title.');
      if (!groups.length || !groups.every(g => TEAMS.includes(g))) throw fail(400, 'Choose at least one team.');
      if (pass.length < 8 || pass.length > 200) throw fail(400, 'The password needs at least 8 characters.');
      const base = name.normalize('NFD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'person';
      let id = base;
      for (let n = 2; !await db.get('INSERT INTO {users} (id, name, title, groups, password) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING RETURNING id', id, name, title, groups, hashPassword(pass)); n++) id = `${base}-${n}`;
      await audit(db, user.id, 'person added', { name, groups });
      return team();
    }],
    ['POST', /^\/api\/team\/([\w-]+)$/, async ({ user, args, body }) => {
      exec(user); notDemo(args[0]);
      if (args[0] === user.id) throw fail(400, "You can't turn off your own access.");
      const row = await db.get('UPDATE {users} SET disabled = $2 WHERE id = $1 RETURNING name', args[0], body.disabled === true) || missing();
      if (body.disabled === true) await db.all('DELETE FROM {sessions} WHERE user_id = $1', args[0]);
      await audit(db, user.id, body.disabled === true ? 'access turned off' : 'access turned on', { name: row.name });
      return team();
    }],
    ['POST', /^\/api\/password$/, async ({ user, body }) => {
      noPasswords();
      notDemo(user.id);
      if (!loginLimit('password ' + user.id)) throw fail(429, 'Too many tries. Wait a minute.');
      const now = await db.get('SELECT password FROM {users} WHERE id = $1', user.id), next = String(body.next || '');
      if (!checkPassword(String(body.current || ''), now.password)) throw fail(400, 'The current password is wrong.');
      if (next.length < 8 || next.length > 200) throw fail(400, 'The password needs at least 8 characters.');
      await db.all('UPDATE {users} SET password = $2 WHERE id = $1', user.id, hashPassword(next));
      await audit(db, user.id, 'password changed', {});
      return { ok: true };
    }],
    ['POST', /^\/api\/ask$/, answer]
  ];
  const missing = () => { throw fail(404, 'Not found, or outside your access.'); };

  // The demo people share one published password, so a visitor must not be able to lock the others out.
  const notDemo = id => { if (company.users.some(u => u.id === id)) throw fail(400, 'The demo people are fixed. Add a person to try this.'); };
  const place = id => { const i = company.users.findIndex(u => u.id === id); return i < 0 ? company.users.length : i; }, demoFirst = list => list.sort((a, b) => place(a.id) - place(b.id));
  const savedFor = async user => (await db.all('SELECT s.id, s.user_id, s.question, s.content, s.meta, s.read, s.shared, s.at, u.name FROM {saved_answers} s JOIN {users} u ON u.id = s.user_id WHERE s.user_id = $1 OR s.shared ORDER BY s.at DESC LIMIT 200', user.id))
    .filter(a => canSee(brain, user, a)).map(({ user_id, read, ...a }) => ({ ...a, mine: user_id === user.id }));
  const team = async () => demoFirst(await db.all('SELECT id, name, title, groups, disabled FROM {users} ORDER BY added, id')).map(p => ({ ...p, demo: company.users.some(u => u.id === p.id), access: access(brain, p) }));

  const ingest = (system, rows, origin, userId) => oneAtATime(async () => {
    // Build with the new rows before committing, so a malformed row is refused instead of breaking the index.
    let next;
    const count = await db.transaction(async t => {
      try { const c = await store(t, system, rows, { origin }); next = createBrain(await loadRaw(t, company)); await audit(t, userId, origin === 'upload' ? 'document added' : 'rows received', { system, ...c }); return c; }
      catch (e) { throw e.code && !e.code.startsWith('22') ? e : fail(400, 'Those rows could not be read: ' + e.message); }   // database errors carry a code, class 22 means bad data
    });
    brain = next;
    stamp = await version();
    return count;
  });

  async function answer({ user, body, res, req }) {
    const question = String(body.question || '').replaceAll('\0', '').trim();
    if (!question || question.length > 2000) throw fail(400, 'Ask a question of up to 2,000 characters.');
    if (!askLimit(openDemo ? address(req) : user.id)) throw fail(429, 'Too many questions at once. Wait a minute.');
    const chosen = [body.sources || []].flat();
    if (!chosen.every(s => SYSTEMS.includes(s))) throw fail(400, 'Unknown system.');
    const reader = chosen.length && chosen.length < SYSTEMS.length ? { ...user, sources: chosen } : user;
    const history = body.conversation ? (await conversation(user, String(body.conversation))).messages.map(({ role, content }) => ({ role, content })) : [];
    const id = body.conversation ? String(body.conversation) : crypto.randomUUID();
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
    const send = e => { if (!res.destroyed) res.write(JSON.stringify(e) + '\n'); };
    send({ type: 'conversation', id });
    let last;
    try {
      for await (const e of ask({ brain, company, user: reader, question, history, model, saved })) { last = e; send(e); }
      const message = await db.transaction(async t => {
        await t.all('INSERT INTO {conversations} (id, user_id, title) VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET updated_at = now()', id, user.id, question.slice(0, 90));
        await t.all("INSERT INTO {messages} (conversation_id, role, content, meta) VALUES ($1, 'user', $2, '{}')", id, question);
        const row = await t.get("INSERT INTO {messages} (conversation_id, role, content, meta) VALUES ($1, 'assistant', $2, $3) RETURNING id", id, last.text, JSON.stringify({ mode: last.mode, note: last.note, cited: last.cited, records: last.records, sources: reader.sources }));
        await audit(t, user.id, 'question', { question: question.slice(0, 200), answered_by: last.mode, read: last.records.length, cited: last.cited });
        return row.id;
      });
      send({ type: 'stored', message });
    } catch (e) { console.error(e); send({ type: 'error', message: 'Something went wrong while answering. Try again.' }); }
    res.end();
  }

  async function readBody(req) {
    if (!/^application\/json/.test(req.headers['content-type'] || '')) throw fail(415, 'Send JSON.');
    let size = 0; const parts = [];
    for await (const p of req) { size += p.length; if (size > 2e6) throw fail(413, 'Request is too large.'); parts.push(p); }
    try { return JSON.parse(Buffer.concat(parts).toString('utf8') || '{}') || {}; } catch { throw fail(400, 'That is not valid JSON.'); }
  }

  function serveFile(res, url) {
    let name;
    try { name = decodeURIComponent(url.pathname); } catch { throw fail(400, 'Bad address.'); }
    if (name === '/') name = '/index.html';
    // Only these two folders are public. The data folder is never served.
    const base = name.startsWith('/core/') ? ROOT : path.join(ROOT, 'public'), file = path.join(base, name);
    if (!file.startsWith((name.startsWith('/core/') ? path.join(ROOT, 'core') : base) + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw fail(404, 'Page not found.');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(fs.readFileSync(file));
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; frame-ancestors 'none'; base-uri 'none'");
    try {
      const url = new URL(req.url, 'http://localhost');
      if (!url.pathname.startsWith('/api/')) { if (req.method !== 'GET') throw fail(405, 'Method not allowed.'); return serveFile(res, url); }
      const route = routes.find(([m, p]) => m === req.method && p.test(url.pathname));
      if (!route) throw fail(404, 'No such endpoint.');
      const user = await currentUser(db, req);
      if (!route[3] && !user) throw fail(401, 'Sign in first.');
      if (openDemo && user) { if (req.method !== 'GET' && !changeLimit(address(req))) throw fail(429, 'Too many changes at once. Wait a minute.'); await keepUp(); }
      const body = req.method === 'POST' ? await readBody(req) : {};
      const args = url.pathname.match(route[1]).slice(1).map(decodeURIComponent);
      const result = await route[2]({ req, res, url, user, body, args });
      if (!res.headersSent) { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(result)); }
    } catch (e) {
      if (!e.status) console.error(e);
      if (res.headersSent) return res.end();
      res.writeHead(e.status || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.status ? e.message : 'Something went wrong on the server.' }));
    }
  });
  return { server, db, sync, close: async () => { server.closeAllConnections(); server.close(); await queue; await db.close(); }, get brain() { return brain; } };
}
