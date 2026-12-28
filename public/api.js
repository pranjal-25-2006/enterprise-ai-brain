// One interface, two back ends. "server" talks to the API. "static" runs the same core in the page for the hosted demo.
const page = document.querySelector('meta[name=throughline-mode]').content;
export const mode = page;

async function request(path, { method = 'GET', body } = {}) {
  const r = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || 'The server did not answer.'), { status: r.status });
  return data;
}

const post = (path, body = {}) => request(path, { method: 'POST', body });
const e = encodeURIComponent;

const server = {
  me: () => request('/api/me'), people: () => request('/api/login'), login: (user, password) => post('/api/login', { user, password }), logout: () => post('/api/logout'),
  findings: () => request('/api/findings'), handle: (id, handled) => post('/api/findings', { id, handled }),
  companies: () => request('/api/companies'), company: id => request('/api/companies/' + e(id)), record: id => request('/api/records/' + e(id)), search: q => request('/api/search?q=' + e(q)),
  sources: () => request('/api/sources'), sync: () => post('/api/sync'), addDocument: d => post('/api/documents', d),
  quality: () => request('/api/quality'), activity: () => request('/api/activity'),
  conversations: () => request('/api/conversations'), conversation: id => request('/api/conversations/' + e(id)), forget: id => request('/api/conversations/' + e(id), { method: 'DELETE' }),
  async *ask({ question, conversation, signal }) {
    const r = await fetch('/api/ask', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question, conversation }) });
    if (!r.ok) throw Object.assign(new Error((await r.json().catch(() => ({}))).error || 'The server did not answer.'), { status: r.status });
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) if (line) yield JSON.parse(line);
    }
  }
};

async function makeStatic() {
  const [{ createBrain }, { ask }, { evaluate }, raw] = await Promise.all([
    import('./core/brain.js'), import('./core/ask.js'), import('./core/quality.js'), fetch('./data.json').then(r => r.json()).then(d => d[0])]);
  let brain = createBrain(raw), user = raw.company.users[0], sample = null, blocked = false;
  const handled = new Map(), talks = new Map(), syncedAt = new Date().toISOString();
  window.claude?.use?.('sample').then(s => { sample = s; dispatchEvent(new Event('claude-ready')); });
  const LABEL = { crm: ['CRM', 'JSON export'], erp: ['ERP', 'CSV exports'], mail: ['Email', 'EML files'], docs: ['Documents', 'Markdown files'] };
  const WHY = { not_granted: 'Claude was not allowed on this page.', sampling_disabled: 'Claude is not available on this account.', rate_limited: 'Your Claude usage limit was reached.', session_expired: 'Sign in to Claude again.', refused: 'Claude declined this question.' };
  const findings = () => brain.signalsFor(user).map(s => ({ ...s, handled: handled.get(s.id) || null }));
  const missing = () => { throw new Error('Not found, or outside your access.'); };

  const model = signal => async ({ system, messages, tools, onText }) => {
    const [first, ...rest] = messages;
    const canUseTools = (await sample.limits().catch(() => null))?.tools;
    try {
      const { text, truncated } = await sample([{ role: 'user', content: system + '\n\n' + first.content }, ...rest], {
        cache: false, signal, onText: ({ text }) => onText(text),
        ...(canUseTools ? { tools: tools.map(({ run, ...t }) => ({ ...t, execute: run })) } : {})
      });
      return truncated ? text + '\n\nThis answer was cut short.' : text;
    } catch (x) {
      if (['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled'].includes(x.code)) blocked = true;
      throw { userMessage: (WHY[x.code] || 'Claude could not answer just now.') + ' This shows the matching records instead.' };
    }
  };
  return {
    me: async () => ({ mode: 'static', claude: Boolean(sample) && !blocked, company: raw.company.name, asOf: brain.asOf, user, users: raw.company.users, counts: brain.counts(user), examples: raw.examples.filter(x => x.user === user.id).map(x => x.question), openFindings: findings().filter(f => !f.handled).length }),
    switchUser: id => { user = raw.company.users.find(u => u.id === id); },
    findings: async () => findings(),
    handle: async (id, on) => { on ? handled.set(id, { by: user.name, at: new Date().toISOString() }) : handled.delete(id); return findings(); },
    companies: async () => brain.companyList(user), company: async id => brain.company(user, id) || missing(), record: async id => brain.record(user, id) || missing(),
    search: async q => brain.search(user, q, { limit: 12 }).map(h => ({ ...h.record, score: h.score })),
    sources: async () => Object.entries(LABEL).map(([id, [label, format]]) => ({ id, label, format, records: brain.records.filter(r => r.source === id).length, last: { at: syncedAt } })),
    addDocument: async ({ title, text, groups }) => {
      const id = 'DOC-' + (Math.max(...raw.docs.map(d => Number(d.meta.id.slice(4)))) + 1);
      raw.docs.push({ meta: { id, title, date: brain.asOf, groups: groups === 'all' ? 'all' : user.groups[0], status: 'current' }, body: text });
      brain = createBrain(raw);
      return { id, sections: brain.records.filter(r => r.fields.document === id).length };
    },
    quality: async () => evaluate(brain, raw.company.users, raw.golden),
    conversations: async () => [], 
    async *ask({ question, conversation, signal, live }) {
      const id = conversation || crypto.randomUUID(), history = talks.get(id) || [];
      yield { type: 'conversation', id };
      for await (const x of ask({ brain, company: raw.company, user, question, history, saved: raw.examples, preferSaved: !live, model: sample && !blocked ? model(signal) : null })) {
        if (x.type === 'done') talks.set(id, [...history, { role: 'user', content: question }, { role: 'assistant', content: x.text }]);
        yield x;
      }
    }
  };
}
export const api = page === 'static' ? await makeStatic() : server;
