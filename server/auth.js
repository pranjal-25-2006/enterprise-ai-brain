import crypto from 'node:crypto';
import { sha } from './db.js';

const HOURS = 12;
const hash = (password, salt) => crypto.scryptSync(password, salt, 32).toString('hex');

export const hashPassword = p => { const salt = crypto.randomBytes(16).toString('hex'); return `${salt}:${hash(p, salt)}`; };
export function checkPassword(password, stored) {
  const [salt, good] = stored.split(':');
  return crypto.timingSafeEqual(Buffer.from(hash(password, salt), 'hex'), Buffer.from(good, 'hex'));
}

export async function seedUsers(db, users, password) {
  for (const u of users) await db.all(`INSERT INTO {users} (id, name, title, groups, password) VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (id) DO UPDATE SET name = excluded.name, title = excluded.title, groups = excluded.groups`, u.id, u.name, u.title, u.groups, hashPassword(password));
}

const DUMMY = hashPassword('no such user');
export async function login(db, id, password) {
  const u = await db.get('SELECT * FROM {users} WHERE id = $1 AND NOT disabled', id);
  const ok = checkPassword(password, u?.password || DUMMY);   // same work either way, so timing does not reveal who exists
  return u && ok ? openSession(db, u.id) : null;
}

export async function openSession(db, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await db.all('DELETE FROM {sessions} WHERE expires_at < now()');
  await db.all('INSERT INTO {sessions} (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(hours => $3))', sha(token), userId, HOURS);
  return token;
}

const tokenOf = req => (req.headers.cookie || '').match(/(?:^|;\s*)tl_session=([\w-]+)/)?.[1] || '';
export async function currentUser(db, req) {
  const token = tokenOf(req);
  return token ? await db.get('SELECT u.id, u.name, u.title, u.groups FROM {sessions} s JOIN {users} u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now() AND NOT u.disabled', sha(token)) || null : null;
}
export const logout = (db, req) => db.all('DELETE FROM {sessions} WHERE token_hash = $1', sha(tokenOf(req)));
export const cookie = (token, secure) => `tl_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${token ? HOURS * 3600 : 0}${secure ? '; Secure' : ''}`;

// At most `max` events per key in each window.
export function limiter(max, windowMs) {
  const hits = new Map();
  return key => {
    const t = Date.now(), list = (hits.get(key) || []).filter(x => t - x < windowMs);
    if (hits.size > 5000) hits.clear();
    list.push(t); hits.set(key, list);
    return list.length <= max;
  };
}
