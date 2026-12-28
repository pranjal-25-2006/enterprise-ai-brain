// Pulls each system into the database, storing only what changed, then rebuilds the knowledge layer from the database.
import { now, sha, transaction } from './db.js';

export const KINDS = {
  crm: { accounts: r => r.id, deals: r => r.id },
  erp: { suppliers: r => r.id, inventory: r => r.sku, sales_orders: r => r.id, purchase_orders: r => r.id, invoices: r => r.id },
  mail: { messages: r => r.id },
  docs: { documents: r => r.meta.id }
};
const asKinds = (system, pulled) => system === 'mail' ? { messages: pulled } : system === 'docs' ? { documents: pulled } : pulled;

// origin separates rows owned by the scheduled pull from rows pushed or uploaded, so a pull never deletes an upload.
export function store(db, system, pulled, { origin = 'pull', removeMissing = false } = {}) {
  const count = { added: 0, updated: 0, removed: 0 };
  const get = db.prepare('SELECT hash, origin FROM source_rows WHERE system = ? AND kind = ? AND id = ?');
  const put = db.prepare(`INSERT INTO source_rows (system, kind, id, origin, payload, hash, position, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (system, kind, id) DO UPDATE SET origin = excluded.origin, payload = excluded.payload, hash = excluded.hash, updated_at = excluded.updated_at`);
  for (const [kind, idOf] of Object.entries(KINDS[system])) {
    const rows = pulled[kind] || [], seen = new Set();
    rows.forEach((row, i) => {
      const id = String(idOf(row) ?? ''), payload = JSON.stringify(row), hash = sha(payload);
      if (!id || id === 'undefined') throw new Error(`A ${kind} row has no id`);
      seen.add(id);
      const old = get.get(system, kind, id);
      if (old?.hash === hash) return;
      put.run(system, kind, id, origin, payload, hash, i, now());
      count[old ? 'updated' : 'added']++;
    });
    if (removeMissing) for (const { id } of db.prepare('SELECT id FROM source_rows WHERE system = ? AND kind = ? AND origin = ?').all(system, kind, origin)) {
      if (!seen.has(id)) { db.prepare('DELETE FROM source_rows WHERE system = ? AND kind = ? AND id = ?').run(system, kind, id); count.removed++; }
    }
  }
  return count;
}

export function syncAll(db, connectors) {
  return Object.entries(connectors).map(([system, c]) => {
    let result;
    try { result = transaction(db, () => store(db, system, asKinds(system, c.pull()), { removeMissing: true })); }
    catch (e) { result = { added: 0, updated: 0, removed: 0, error: e.message }; }   // one broken system must not stop the others
    db.prepare('INSERT INTO sync_runs (system, at, added, updated, removed, error) VALUES (?, ?, ?, ?, ?, ?)').run(system, now(), result.added, result.updated, result.removed, result.error ?? null);
    return { system, ...result };
  });
}

export function loadRaw(db, company) {
  const rows = (system, kind) => db.prepare('SELECT payload FROM source_rows WHERE system = ? AND kind = ? ORDER BY position, id').all(system, kind).map(r => JSON.parse(r.payload));
  const table = system => Object.fromEntries(Object.keys(KINDS[system]).map(k => [k, rows(system, k)]));
  return { company, crm: table('crm'), erp: table('erp'), mail: rows('mail', 'messages'), docs: rows('docs', 'documents') };
}
