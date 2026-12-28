import fs from 'node:fs';
import { createApp } from './app.js';

if (fs.existsSync('.env')) process.loadEnvFile('.env');
const env = process.env;
if (!env.DATABASE_URL) {
  console.error('Set DATABASE_URL to your Neon connection string, in the environment or in a .env file. See .env.example.');
  process.exit(1);
}
const model = env.ANTHROPIC_API_KEY ? (await import('./model.js')).claudeModel() : null;   // optional
const app = await createApp({
  databaseUrl: env.DATABASE_URL, schema: env.DB_SCHEMA || undefined, model, password: env.DEMO_PASSWORD || undefined,
  ingestToken: env.INGEST_TOKEN || '', secureCookie: env.SECURE_COOKIE === '1'
});
const minutes = Number(env.SYNC_MINUTES || 15);
if (minutes > 0) setInterval(() => app.sync(null, { onlyIfChanged: true }).catch(e => console.error('Sync failed:', e.message)), minutes * 60e3).unref();
const port = Number(env.PORT || 4310);
app.server.listen(port, env.HOST || '127.0.0.1', () => console.log(`Throughline is on http://localhost:${port} with ${app.brain.records.length} records. Answers come from ${model ? 'Claude' : 'the built-in answer engine'}.`));
for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => app.close().finally(() => process.exit(0)));
