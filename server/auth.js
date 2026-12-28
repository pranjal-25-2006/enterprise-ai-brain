import crypto from 'node:crypto';
import { sha } from './db.js';

const HOURS = 12;
const hash = (password, salt) => crypto.scryptSync(password, salt, 32).toString('hex');

export const hashPassword = p => { const salt = crypto.randomBytes(16).toString('hex'); return `${salt}:${hash(p, salt)}`; };
export function checkPassword(password, stored) {
  const [salt, good] = stored.split(':');
  return crypto.timingSafeEqual(Buffer.from(hash(password, salt), 'hex'), Buffer.from(good, 'hex'));
}

export function seedUsers(db, users, password) {
  for (const u of users) {
    if (db.prepare('SELECT 1 FROM users WHERE id = ?').get(u.id)) db.prepare('UPDATE users SET name = ?, title = ?, groups = ? WHERE id = ?').run(u.name, u.title, JSON.stringify(u.groups), u.id);
    else db.prepare('INSERT INTO users (id, name, title, groups, password) VALUES (?, ?, ?, ?, ?)').run(u.id, u.name, u.title, JSON.stringify(u.groups), hashPassword(password));
  }
}

const DUMMY = hashPassword('no such user');
export function login(db, id, password) {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  const ok = checkPassword(password, u?.password || DUMMY);   // same work either way, so timing does not reveal who exists
  if (!u || !ok) return null;
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(sha(token), u.id, Date.now() + HOURS * 3600e3);
  return token;
}

const tokenOf = req => (req.headers.cookie || '').match(/(?:^|;\s*)tl_session=([\w-]+)/)?.[1] || '';
export function currentUser(db, req) {
  const u = db.prepare('SELECT u.id, u.name, u.title, u.groups FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?').get(sha(tokenOf(req)), Date.now());
  return u ? { ...u, groups: JSON.parse(u.groups) } : null;
}
export const logout = (db, req) => db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(tokenOf(req)));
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
