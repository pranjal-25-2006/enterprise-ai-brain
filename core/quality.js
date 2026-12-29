// Measures retrieval and the built-in answers on questions with known evidence, and checks that no one is ever given a record they may not read.
import { canRead } from './brain.js';
import { compose } from './compose.js';

export function evaluate(brain, users, golden) {
  const cases = golden.map(g => {
    const user = users.find(u => u.id === g.user);
    const question = brain.spell(user, g.question), evidence = brain.gather(user, question), got = evidence.records.map(r => r.id), answer = compose(brain, user, question, evidence);
    const found = g.needs.filter(id => got.includes(id));
    return { question: g.question, user: user.name, needs: g.needs, missing: g.needs.filter(id => !found.includes(id)), unsaid: g.says.filter(x => !answer.includes(x)), found: found.length, read: got.length };
  });
  let checks = 0;
  const leaks = [];
  for (const user of users) for (const g of golden) {
    const e = brain.gather(user, g.question);
    const ids = [...e.records.map(r => r.id), ...e.signals.flatMap(s => s.evidence), ...brain.search(user, g.question, { limit: 50 }).map(h => h.record.id)];
    for (const id of ids) { checks++; if (!canRead(user, brain.records.find(r => r.id === id))) leaks.push({ user: user.name, id }); }
  }
  const needed = cases.reduce((n, c) => n + c.needs.length, 0), found = cases.reduce((n, c) => n + c.found, 0);
  return { cases, needed, found, answered: cases.filter(c => !c.unsaid.length).length, checks, leaks };
}
