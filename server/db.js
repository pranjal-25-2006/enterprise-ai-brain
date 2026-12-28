// Postgres access. Made for Neon, works with any Postgres 14 or later.
import crypto from 'node:crypto';
import pg from 'pg';

pg.types.setTypeParser(pg.types.builtins.INT8, Number);   // our counters stay far below 2^53

const SCHEMA = `
CREATE SCHEMA IF NOT EXISTS "$S";
CREATE TABLE IF NOT EXISTS "$S".users (id text PRIMARY KEY, name text NOT NULL, title text NOT NULL, groups text[] NOT NULL, password text NOT NULL);
CREATE TABLE IF NOT EXISTS "$S".sessions (token_hash text PRIMARY KEY, user_id text NOT NULL REFERENCES "$S".users(id) ON DELETE CASCADE, expires_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS "$S".source_rows (
  system text NOT NULL, kind text NOT NULL, id text NOT NULL, origin text NOT NULL, payload json NOT NULL, hash text NOT NULL,
  position integer NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (system, kind, id));
CREATE TABLE IF NOT EXISTS "$S".sync_runs (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, system text NOT NULL, at timestamptz NOT NULL DEFAULT now(), added integer NOT NULL, updated integer NOT NULL, removed integer NOT NULL, error text);
CREATE TABLE IF NOT EXISTS "$S".conversations (id uuid PRIMARY KEY, user_id text NOT NULL REFERENCES "$S".users(id) ON DELETE CASCADE, title text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS "$S".messages (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, conversation_id uuid NOT NULL REFERENCES "$S".conversations(id) ON DELETE CASCADE, role text NOT NULL, content text NOT NULL, meta jsonb NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS "$S".finding_state (finding_id text PRIMARY KEY, status text NOT NULL, user_id text NOT NULL REFERENCES "$S".users(id), at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS "$S".audit (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), user_id text, action text NOT NULL, detail jsonb NOT NULL);
ALTER TABLE "$S".users ADD COLUMN IF NOT EXISTS disabled boolean NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS added timestamptz NOT NULL DEFAULT now();
CREATE TABLE IF NOT EXISTS "$S".saved_answers (id uuid PRIMARY KEY, user_id text NOT NULL REFERENCES "$S".users(id) ON DELETE CASCADE, question text NOT NULL, content text NOT NULL, meta jsonb NOT NULL, read text[] NOT NULL, shared boolean NOT NULL DEFAULT false, at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS sync_runs_by_system ON "$S".sync_runs(system, id DESC);
CREATE INDEX IF NOT EXISTS messages_by_conversation ON "$S".messages(conversation_id, id);
CREATE INDEX IF NOT EXISTS conversations_by_user ON "$S".conversations(user_id, updated_at DESC);
`;

// In queries, {users} becomes "schema"."users". Naming the schema each time works with Neon's pooled
// connections, where a search_path setting does not reliably stay with the client.
export async function openDb(connectionString, schema = 'throughline') {
  if (!/^[a-z_][a-z0-9_]{0,50}$/.test(schema)) throw new Error('DB_SCHEMA may use small letters, digits and underscores only.');
  const pool = new pg.Pool({ connectionString, max: 5, idleTimeoutMillis: 20e3, connectionTimeoutMillis: 15e3 });
  pool.on('error', e => console.error('An idle database connection closed:', e.message));   // Neon closes idle connections when it sleeps
  const wrap = runner => ({
    async all(sql, ...args) { return (await runner.query(sql.replace(/\{(\w+)\}/g, `"${schema}"."$1"`), args)).rows; },
    async get(sql, ...args) { return (await this.all(sql, ...args))[0]; }
  });
  // The lock stops two servers starting at once from creating the same tables twice.
  await inTransaction(pool, async c => {
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['setup ' + schema]);
    await c.query(SCHEMA.replaceAll('$S', schema));
  });
  return { ...wrap(pool), schema, transaction: work => inTransaction(pool, c => work(wrap(c))), close: () => pool.end() };
}

async function inTransaction(pool, work) {
  const c = await pool.connect();
  let broken;
  try {
    await c.query('BEGIN');
    const result = await work(c);
    await c.query('COMMIT');
    return result;
  } catch (e) {
    await c.query('ROLLBACK').catch(x => { broken = x; });
    throw e;
  } finally { c.release(broken); }
}

export const audit = (db, userId, action, detail) => db.all('INSERT INTO {audit} (user_id, action, detail) VALUES ($1, $2, $3)', userId, action, JSON.stringify(detail));
export const sha = text => crypto.createHash('sha256').update(text).digest('hex');
