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
  me: () => request('/api/me'), people: () => request('/api/login'), login: (user, password) => post('/api/login', { user, password }), visit: user => post('/api/demo', { user }), logout: () => post('/api/logout'),
  overview: () => request('/api/overview'), findings: () => request('/api/findings'), handle: (id, handled) => post('/api/findings', { id, handled }),
  companies: () => request('/api/companies'), company: id => request('/api/companies/' + e(id)), record: id => request('/api/records/' + e(id)), search: q => request('/api/search?q=' + e(q)),
  sources: () => request('/api/sources'), sync: () => post('/api/sync'), addDocument: d => post('/api/documents', d),
  saved: () => request('/api/saved'), save: message => post('/api/saved', { message }), share: (id, shared) => post('/api/saved/' + e(id), { shared }), unsave: id => request('/api/saved/' + e(id), { method: 'DELETE' }),
  team: () => request('/api/team'), addPerson: p => post('/api/team', p), setAccess: (id, disabled) => post('/api/team/' + e(id), { disabled }), changePassword: (current, next) => post('/api/password', { current, next }),
  quality: () => request('/api/quality'), activity: () => request('/api/activity'),
  conversations: () => request('/api/conversations'), conversation: id => request('/api/conversations/' + e(id)), forget: id => request('/api/conversations/' + e(id), { method: 'DELETE' }),
  async *ask({ question, conversation, sources, signal }) {
    const r = await fetch('/api/ask', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question, conversation, sources }) });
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
  const [{ createBrain }, { ask }, { evaluate }, { overview, suggestions, access, canSee, restsOn }, raw] = await Promise.all([
    import('./core/brain.js'), import('./core/ask.js'), import('./core/quality.js'), import('./core/overview.js'), fetch('./data.json').then(r => r.json()).then(d => d[0])]);
  let brain = createBrain(raw), user = raw.company.users[0], sample = null, blocked = false;
  const people = raw.company.users.map(u => ({ ...u, demo: true, disabled: false }));
  let kept = [], messages = 0;
  const mine = () => kept.filter(a => canSee(brain, user, a)).map(({ user_id, read, ...a }) => ({ ...a, mine: user_id === user.id }));
  const team = () => people.map(p => ({ ...p, access: access(brain, p) }));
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
      throw { userMessage: (WHY[x.code] || 'Claude could not answer just now.') + ' The built-in answer engine wrote this instead.' };
    }
  };
  return {
    me: async () => ({ mode: 'static', claude: Boolean(sample) && !blocked, company: raw.company.name, asOf: brain.asOf, user, users: people.filter(p => !p.disabled), counts: brain.counts(user), examples: suggestions(user, raw.company.users, raw.examples, raw.golden), openFindings: findings().filter(f => !f.handled).length }),
    switchUser: id => { user = people.find(u => u.id === id); },
    overview: async () => overview(brain, user, findings()), findings: async () => findings(),
    handle: async (id, on) => { on ? handled.set(id, { by: user.name, at: new Date().toISOString() }) : handled.delete(id); return findings(); },
    companies: async () => brain.companyList(user), company: async id => brain.company(user, id) || missing(), record: async id => brain.record(user, id) || missing(),
    search: async q => brain.search(user, q, { limit: 12 }).map(h => ({ ...h.record, score: h.score })),
    sources: async () => Object.entries(LABEL).map(([id, [label, format]]) => ({ id, label, format, records: brain.records.filter(r => r.source === id).length, last: { at: syncedAt } })),
    addDocument: async ({ title, text, groups }) => {
      const id = 'DOC-' + String(raw.docs.length + 1).padStart(2, '0');
      raw.docs.push({ meta: { id, title, date: brain.asOf, groups: groups === 'all' ? 'all' : user.groups[0], status: 'current' }, body: text });
      brain = createBrain(raw);
      return { id, sections: brain.records.filter(r => r.fields.document === id).length };
    },
    quality: async () => evaluate(brain, raw.company.users, raw.golden),
    saved: async () => mine(),
    save: async message => { for (const t of talks.values()) { const i = t.messages.findIndex(m => m.id === message); if (i > 0) { const a = t.messages[i]; kept.unshift({ id: crypto.randomUUID(), user_id: user.id, name: user.name, question: t.messages[i - 1].content, content: a.content, meta: { mode: a.meta.mode }, read: restsOn(a.meta), shared: false, at: new Date().toISOString() }); } } return mine(); },
    share: async (id, shared) => { const a = kept.find(x => x.id === id && x.user_id === user.id); if (a) a.shared = shared; return mine(); },
    unsave: async id => { kept = kept.filter(x => x.id !== id || x.user_id !== user.id); return mine(); },
    team: async () => team(),
    addPerson: async ({ name, title, groups }) => { if (!groups.length) throw new Error('Choose at least one team.'); people.push({ id: 'p' + people.length, name, title, groups, demo: false, disabled: false }); return team(); },
    setAccess: async (id, disabled) => { const p = people.find(x => x.id === id); if (p.demo) throw new Error('The demo people are fixed.'); p.disabled = disabled; return team(); },
    conversations: async () => [...talks].filter(([, t]) => t.user === user.id).map(([id, t]) => ({ id, title: t.messages[0].content, updated_at: t.at })).reverse(),
    conversation: async id => ({ id, messages: talks.get(id).messages }), forget: async id => { talks.delete(id); },
    async *ask({ question, conversation, sources, signal, live }) {
      const id = conversation || crypto.randomUUID(), talk = talks.get(id) || { user: user.id, messages: [] }, reader = sources?.length && sources.length < 4 ? { ...user, sources } : user;
      yield { type: 'conversation', id };
      for await (const x of ask({ brain, company: raw.company, user: reader, question, history: talk.messages, saved: raw.examples, model: live && sample && !blocked ? model(signal) : null })) {
        yield x;
        if (x.type !== 'done') continue;
        const { type, text, ...meta } = x;
        talk.messages.push({ id: ++messages, role: 'user', content: question, meta: {} }, { id: ++messages, role: 'assistant', content: text, meta: { ...meta, sources: reader.sources } });
        talk.at = new Date().toISOString();
        talks.set(id, talk);
        yield { type: 'stored', message: messages };
      }
    }
  };
}
export const api = page === 'static' ? await makeStatic() : server;
