// Builds dist/: the same app and core with the data bundled, so it can be hosted as plain files without a server.
import fs from 'node:fs';
import { connectors, loadCompany } from '../server/connectors/files.js';

const root = new URL('..', import.meta.url).pathname, out = root + 'dist/';
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(root + 'public', out, { recursive: true });
fs.cpSync(root + 'core', out + 'core', { recursive: true });
const raw = { company: loadCompany(root + 'data') };
for (const [k, c] of Object.entries(connectors(root + 'data'))) raw[k] = c.pull();
raw.examples = JSON.parse(fs.readFileSync(root + 'data/examples.json'));
raw.golden = JSON.parse(fs.readFileSync(root + 'data/quality.json'));
fs.writeFileSync(out + 'data.json', JSON.stringify([raw]));
fs.writeFileSync(out + 'index.html', fs.readFileSync(out + 'index.html', 'utf8').replace('throughline-mode" content="server"', 'throughline-mode" content="static"'));
console.log('Built dist/');
