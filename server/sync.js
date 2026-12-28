// Pulls each system into the database, storing only what changed. The knowledge layer is then rebuilt from the database.
import { sha } from './db.js';

export const KINDS = {
  crm: { accounts: r => r.id, deals: r => r.id },
  erp: { suppliers: r => r.id, inventory: r => r.sku, sales_orders: r => r.id, purchase_orders: r => r.id, invoices: r => r.id },
  mail: { messages: r => r.id },
  docs: { documents: r => r.meta.id }
};
const asKinds = (system, pulled) => system === 'mail' ? { messages: pulled } : system === 'docs' ? { documents: pulled } : pulled;

// origin separates rows owned by the scheduled pull from rows pushed or uploaded, so a pull never deletes an upload.
export async function store(db, system, pulled, { origin = 'pull', removeMissing = false } = {}) {
  const count = { added: 0, updated: 0, removed: 0 }, changed = [], gone = [];
  const old = new Map((await db.all('SELECT kind, id, hash, origin FROM {source_rows} WHERE system = $1', system)).map(r => [r.kind + '/' + r.id, r]));
  for (const [kind, idOf] of Object.entries(KINDS[system])) {
    const seen = new Set();
    (pulled[kind] || []).forEach((row, position) => {
      const id = String(idOf(row) ?? '');
      if (!id) throw new Error(`A ${kind} row has no id`);
      seen.add(id);
      const hash = sha(JSON.stringify(row)), before = old.get(kind + '/' + id);
      if (before?.hash === hash) return;
      changed.push({ kind, id, payload: row, hash, position });
      count[before ? 'updated' : 'added']++;
    });
    if (removeMissing) for (const r of old.values()) if (r.kind === kind && r.origin === origin && !seen.has(r.id)) gone.push({ kind, id: r.id });
  }
  // One statement for all rows: each round trip to a hosted database costs time.
  if (changed.length) await db.all(`INSERT INTO {source_rows} (system, kind, id, origin, payload, hash, position)
    SELECT $1, x.kind, x.id, $2, x.payload, x.hash, x.position FROM json_to_recordset($3::json) AS x(kind text, id text, payload json, hash text, position integer)
    ON CONFLICT (system, kind, id) DO UPDATE SET origin = excluded.origin, payload = excluded.payload, hash = excluded.hash, updated_at = now()`, system, origin, JSON.stringify(changed));
  if (gone.length) await db.all('DELETE FROM {source_rows} s USING jsonb_to_recordset($2::jsonb) AS x(kind text, id text) WHERE s.system = $1 AND s.kind = x.kind AND s.id = x.id', system, JSON.stringify(gone));
  count.removed = gone.length;
  return count;
}

// Reading the files is separate from storing them, so an unchanged schedule run never wakes the database.
export const pullAll = connectors => Object.entries(connectors).map(([system, c]) => {
  try { return { system, rows: asKinds(system, c.pull()) }; } catch (e) { return { system, error: e.message }; }   // one broken system must not stop the others
});

export async function syncAll(db, pulled) {
  const results = [];
  for (const { system, rows, error } of pulled) {
    let r = { added: 0, updated: 0, removed: 0, error };
    if (!error) try { r = await db.transaction(t => store(t, system, rows, { removeMissing: true })); } catch (e) { r.error = e.message; }
    await db.all('INSERT INTO {sync_runs} (system, added, updated, removed, error) VALUES ($1, $2, $3, $4, $5)', system, r.added, r.updated, r.removed, r.error ?? null);
    results.push({ system, ...r });
  }
  return results;
}

export async function loadRaw(db, company) {
  const all = await db.all('SELECT system, kind, payload FROM {source_rows} ORDER BY position, id');
  const rows = (system, kind) => all.filter(r => r.system === system && r.kind === kind).map(r => r.payload);
  const table = system => Object.fromEntries(Object.keys(KINDS[system]).map(k => [k, rows(system, k)]));
  return { company, crm: table('crm'), erp: table('erp'), mail: rows('mail', 'messages'), docs: rows('docs', 'documents') };
}
