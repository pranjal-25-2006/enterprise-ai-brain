import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb, audit, now, transaction } from './db.js';
import { KINDS, loadRaw, store, syncAll } from './sync.js';
import { connectors as fileConnectors, loadCompany } from './connectors/files.js';
import { seedUsers, login, logout, currentUser, cookie, limiter } from './auth.js';
import { createBrain } from '../core/brain.js';
import { ask } from '../core/ask.js';
import { evaluate } from '../core/quality.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };
const fail = (status, message) => Object.assign(new Error(message), { status });

export function createApp({ dbFile, dataDir = path.join(ROOT, 'data'), model = null, password = 'kestrel-demo', ingestToken = '', secureCookie = false } = {}) {
  const db = openDb(dbFile), company = loadCompany(dataDir), connectors = fileConnectors(dataDir);
  const json = f => JSON.parse(fs.readFileSync(path.join(dataDir, f), 'utf8'));
  const saved = json('examples.json'), golden = json('quality.json');
  seedUsers(db, company.users, password);
  let brain;
  const rebuild = () => { brain = createBrain(loadRaw(db, company)); };
  const sync = userId => { const r = syncAll(db, connectors); rebuild(); audit(db, userId, 'sync', r); return r; };
  sync(null);

  const loginLimit = limiter(10, 60e3), askLimit = limiter(20, 60e3);
  const exec = user => { if (!user.groups.includes('exec')) throw fail(403, 'Only leadership can do this.'); };

  const findings = user => {
    const state = new Map(db.prepare('SELECT f.*, u.name FROM finding_state f JOIN users u ON u.id = f.user_id').all().map(s => [s.finding_id, s]));
    return brain.signalsFor(user).map(s => { const x = state.get(s.id); return { ...s, handled: x?.status === 'handled' ? { by: x.name, at: x.at } : null }; });
  };
  const sources = () => Object.entries(connectors).map(([id, c]) => ({
    id, label: c.label, format: c.format, records: brain.records.filter(r => r.source === id).length,
    last: db.prepare('SELECT at, added, updated, removed, error FROM sync_runs WHERE system = ? ORDER BY id DESC LIMIT 1').get(id)
  }));
  const conversation = (user, id) => {
    const c = db.prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?').get(id, user.id);
    if (!c) throw fail(404, 'Conversation not found.');
    return { ...c, messages: db.prepare('SELECT role, content, meta FROM messages WHERE conversation_id = ? ORDER BY id').all(id).map(m => ({ ...m, meta: JSON.parse(m.meta) })) };
  };

  // [method, pattern, handler, isPublic]
  const routes = [
    ['GET', /^\/api\/health$/, () => ({ ok: true, records: brain.records.length }), true],
    ['GET', /^\/api\/login$/, () => ({ company: company.name, users: company.users.map(({ id, name, title }) => ({ id, name, title })) }), true],
    ['POST', /^\/api\/login$/, ({ body, req, res }) => {
      if (!loginLimit(req.socket.remoteAddress)) throw fail(429, 'Too many tries. Wait a minute.');
      const token = login(db, String(body.user || ''), String(body.password || ''));
      audit(db, null, token ? 'login' : 'login failed', { user: String(body.user || '').slice(0, 60) });
      if (!token) throw fail(401, 'Wrong name or password.');
      res.setHeader('Set-Cookie', cookie(token, secureCookie));
      return { ok: true };
    }, true],
    ['POST', /^\/api\/logout$/, ({ req, res }) => { logout(db, req); res.setHeader('Set-Cookie', cookie('', secureCookie)); return { ok: true }; }],
    ['POST', /^\/api\/ingest$/, ({ req, body }) => {
      const given = Buffer.from((req.headers.authorization || '').replace(/^Bearer /, '')), want = Buffer.from(ingestToken);
      if (!ingestToken || given.length !== want.length || !crypto.timingSafeEqual(given, want)) throw fail(401, 'Bad or missing ingest token.');
      const { system, kind, rows } = body;
      if (!Object.hasOwn(KINDS, system) || !Object.hasOwn(KINDS[system], kind) || !Array.isArray(rows)) throw fail(400, 'Send { system, kind, rows }.');
      return ingest(system, { [kind]: rows }, 'api', null);
    }, true],

    ['GET', /^\/api\/me$/, ({ user }) => ({
      mode: 'server', claude: Boolean(model), company: company.name, asOf: brain.asOf, user, counts: brain.counts(user), examples: saved.filter(s => s.user === user.id).map(s => s.question),
      openFindings: findings(user).filter(f => !f.handled).length
    })],
    ['GET', /^\/api\/findings$/, ({ user }) => findings(user)],
    ['POST', /^\/api\/findings$/, ({ user, body }) => {
      const s = findings(user).find(x => x.id === body.id);
      if (!s) throw fail(404, 'Finding not found.');
      db.prepare('INSERT INTO finding_state (finding_id, status, user_id, at) VALUES (?, ?, ?, ?) ON CONFLICT (finding_id) DO UPDATE SET status = excluded.status, user_id = excluded.user_id, at = excluded.at').run(s.id, body.handled ? 'handled' : 'open', user.id, now());
      audit(db, user.id, body.handled ? 'finding handled' : 'finding reopened', { finding: s.title });
      return findings(user);
    }],
    ['GET', /^\/api\/companies$/, ({ user }) => brain.companyList(user)],
    ['GET', /^\/api\/companies\/([^/]+)$/, ({ user, args }) => brain.company(user, args[0]) || missing()],
    ['GET', /^\/api\/records\/([^/]+)$/, ({ user, args }) => {
      const r = brain.record(user, args[0]) || missing();
      audit(db, user.id, 'record opened', { id: r.id });
      return r;
    }],
    ['GET', /^\/api\/search$/, ({ user, url }) => brain.search(user, (url.searchParams.get('q') || '').slice(0, 300), { limit: 12 }).map(h => ({ ...h.record, score: h.score }))],
    ['GET', /^\/api\/sources$/, () => sources()],
    ['POST', /^\/api\/sync$/, ({ user }) => { sync(user.id); return sources(); }],
    ['POST', /^\/api\/documents$/, ({ user, body }) => {
      const title = String(body.title || '').trim().slice(0, 140), text = String(body.text || '').trim();
      if (!title || !text) throw fail(400, 'Add a title and some text.');
      if (text.length > 200000) throw fail(413, 'That document is too long. The limit is 200,000 characters.');
      const groups = body.groups === 'all' ? 'all' : user.groups[0];
      const id = 'DOC-' + (Math.max(...brain.records.filter(r => r.fields.document).map(r => Number(r.fields.document.slice(4)))) + 1);
      ingest('docs', { documents: [{ meta: { id, title, date: company.asOf, groups, status: 'current' }, body: text }] }, 'upload', user.id);
      return { id, sections: brain.records.filter(r => r.fields.document === id).length };
    }],
    ['GET', /^\/api\/quality$/, () => evaluate(brain, company.users, golden)],
    ['GET', /^\/api\/activity$/, ({ user }) => {
      exec(user);
      return db.prepare('SELECT a.at, a.action, a.detail, u.name FROM audit a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 100').all().map(a => ({ ...a, detail: JSON.parse(a.detail) }));
    }],
    ['GET', /^\/api\/conversations$/, ({ user }) => db.prepare('SELECT id, title, updated_at FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 30').all(user.id)],
    ['GET', /^\/api\/conversations\/([\w-]+)$/, ({ user, args }) => conversation(user, args[0])],
    ['DELETE', /^\/api\/conversations\/([\w-]+)$/, ({ user, args }) => { conversation(user, args[0]); db.prepare('DELETE FROM conversations WHERE id = ?').run(args[0]); return { ok: true }; }],
    ['POST', /^\/api\/ask$/, answer]
  ];
  const missing = () => { throw fail(404, 'Not found, or outside your access.'); };

  function ingest(system, rows, origin, userId) {
    // Build with the new rows before committing, so a malformed row is refused instead of breaking the index.
    const count = transaction(db, () => {
      const c = store(db, system, rows, { origin });
      try { brain = createBrain(loadRaw(db, company)); } catch (e) { throw fail(400, 'Those rows could not be read: ' + e.message); }
      return c;
    });
    audit(db, userId, origin === 'upload' ? 'document added' : 'rows received', { system, ...count });
    return count;
  }

  async function answer({ user, body, res, req }) {
    const question = String(body.question || '').trim();
    if (!question || question.length > 2000) throw fail(400, 'Ask a question of up to 2,000 characters.');
    if (!askLimit(user.id)) throw fail(429, 'Too many questions at once. Wait a minute.');
    const history = body.conversation ? conversation(user, String(body.conversation)).messages.map(({ role, content }) => ({ role, content })) : [];
    const id = body.conversation ? String(body.conversation) : crypto.randomUUID();
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
    const send = e => { if (!res.destroyed) res.write(JSON.stringify(e) + '\n'); };
    send({ type: 'conversation', id });
    let last;
    try {
      for await (const e of ask({ brain, company, user, question, history, model, saved })) { last = e; send(e); }
      transaction(db, () => {
        db.prepare('INSERT INTO conversations (id, user_id, title, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET updated_at = excluded.updated_at').run(id, user.id, question.slice(0, 90), now());
        const add = db.prepare('INSERT INTO messages (conversation_id, role, content, meta) VALUES (?, ?, ?, ?)');
        add.run(id, 'user', question, '{}');
        add.run(id, 'assistant', last.text, JSON.stringify({ mode: last.mode, note: last.note, cited: last.cited, records: last.records }));
        audit(db, user.id, 'question', { question: question.slice(0, 200), answered_by: last.mode, read: last.records.length, cited: last.cited });
      });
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
      const user = currentUser(db, req);
      if (!route[3] && !user) throw fail(401, 'Sign in first.');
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
  return { server, db, sync, get brain() { return brain; } };
}
