import path from 'node:path';
import { createApp } from './app.js';

const env = process.env;
const useClaude = env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.USE_CLAUDE === '1';   // USE_CLAUDE=1 picks up an `ant auth login` sign-in
const model = useClaude ? (await import('./model.js')).claudeModel() : null;
const app = createApp({
  dbFile: path.resolve(env.DB_FILE || 'var/throughline.db'), model, password: env.DEMO_PASSWORD || undefined,
  ingestToken: env.INGEST_TOKEN || '', secureCookie: env.SECURE_COOKIE === '1'
});
const minutes = Number(env.SYNC_MINUTES || 15);
if (minutes > 0) setInterval(() => app.sync(null), minutes * 60e3).unref();
const port = Number(env.PORT || 4310);
app.server.listen(port, env.HOST || '127.0.0.1', () => console.log(`Throughline is on http://localhost:${port} with ${app.brain.records.length} records. Answers: ${model ? 'Claude' : 'matching records only, set ANTHROPIC_API_KEY for written answers'}.`));
