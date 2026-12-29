// Answers questions about fields and lists straight from the records: who, when, how much, how many, which ones, the largest, the total.
// It accounts for every meaningful word of the question. If one is left over, it says nothing and compose.js quotes the text instead.
import { prettyDate, daysBetween, addDays } from './dates.js';
import { usd } from './normalise.js';
import { nameTokens, idsIn } from './entities.js';
import { tokens } from './text.js';

const cite = (...rows) => [...new Set(rows.flat().filter(Boolean).map(r => typeof r === 'string' ? r : r.id))].map(id => `[[${id}]]`).join('');
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const and = list => list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
const sum = (rows, get) => rows.reduce((n, r) => n + Number(get(r) || 0), 0);
const an = n => /^(8|11|18|8\d)(\D|$)/.test(String(n)) ? 'an' : 'a';
const owns = name => name + (name.endsWith('s') ? "'" : "'s");
const wrote = r => `${r.fields.from.replace(/ <.*/, '')} wrote on ${prettyDate(r.date)}: "${r.text.split('\n\n').slice(1).join(' ').replace(/\s+/g, ' ')}"`;
const closed = r => ['Won', 'Lost'].includes(r.fields.stage);
const MONTH = 'january february march april may june july august september october november december'.split(' ');

// Words that carry no condition of their own. Anything else in a question has to be understood.
const FILLER = new Set(('please list find out say see look need want got go going current currently moment right now actually exactly really just also only all every each any some other per so far already still yet ' +
  'kestrel flow system name number detail info information record type kind whole overall altogether together full complete there here today work value money amount figure add up come make made put take ' +
  'different various several call name code title much many long big large small high low old new end start beginning date day time thing one own part total sum average combine count ' +
  'have be do did will would let know like up down in on off yes and or hi hello hey thank thanks ok quick quickly question check pull open bring remind wonder curious able try use possible maybe perhaps').split(' ').flatMap(w => tokens(w)));

const PLAN = /\b(service|support|maintenance)( (plans?|contracts?|agreements?|levels?|packages?|tiers?))?\b|\bplans?\b/g;
const WORTH = /\b(worth|value[ds]?|amounts?|big|size[ds]?|total(s|led)?|cost(s|ing)?|price[ds]?|pay(s|ing)?|paid|spend(s|ing)?|spent|charg(e|es|ed|ing)|earn(s|ed)?|bring(s|ing)? in|much|for)\b/g;
const EACH = /\b(unit|each|per (unit|pump|kit|piece|item)|a piece|apiece|single)\b/;

// One entry per kind of record. `ask` picks the field, `eat` lists the words it accounts for, `say` states it.
const TYPES = {
  account: {
    noun: /\b(customers?|clients?|accounts?|compan(y|ies)|buyers?|(service|support) (plans?|contracts?))\b/g, one: 'customer', date: r => r.fields.renewal_date, amount: r => r.fields.service_value,
    line: r => `${r.title}: ${r.fields.segment.toLowerCase()}, ${r.fields.service_plan === 'None' ? 'no service plan' : `${r.fields.service_plan} plan at ${usd(r.fields.service_value)} a year, renews ${prettyDate(r.fields.renewal_date)}`}`,
    fields: {
      contact: { who: 1, ask: /\b(contacts?|talk|speak|call|reach|person)\b|\b(who should|who do|who can|who at|who (runs|heads)|who is (the |my |our |their )?(main |key )?\w* ?(at|for|from)\b|who\b.*\b(manager|lead|engineer\w*|maintenance|facilities|director|head|procurement|buyer)\b.*\b(at|for|of|in)\b|get in touch|get hold)/, eat: /\b(main|key|contacts?|talk(ing)?|speak(ing)?|call|reach|charge|in|runs|heads|chasing|plant|site|person|people|manager|lead|engineer\w*|get|touch|hold|email|write|deal(ing)? with|ask|to|with|at|from|side|there|over)\b/g, say: r => `The contact at ${r.title} is ${r.fields.contact}.`, extra: r => `${r.fields.owner} looks after the account` },
      owner: { who: 1, ask: /\b(looks? after|own(s|er)?|manages?|handl(es|ing)|responsible|in charge|(account|customer|relationship) (manager|owner|exec\w*)|sales ?(rep|person)|rep)\b/, eat: /\b(looks?|looking|after|own(s|er|ing)?|manag(es?|er|ing)|handl(es?|ing)|responsible|charge|runs?|account|exec\w*|sales ?(rep|person)|rep|team|our|side|relationship|person)\b/g, say: r => `${r.fields.owner} looks after ${r.title}.` },
      renewal: { when: 1, ask: /\b(renew\w*|run(s|ning)? out|end(s|ing)?|expir\w+|up for|until|over|finish(es)?|laps\w+)\b/, need: /\b(renew\w*|plans?|service|support|maintenance)\b/, eat: /\b(renew\w*|next|upcoming|gold|silver|runs?|running|out|up|for|end(s|ing)?|expir\w+|until|over|finish(es)?|laps\w+|cover(ed)?|current|due|contracts?)\b/g, say: r => r.fields.renewal_date ? `${owns(r.title)} ${r.fields.service_plan} service plan ends on ${prettyDate(r.fields.renewal_date)}.` : `${r.title} has no service plan, so there is nothing to renew.` },
      plan: { ask: /\b(service|support|maintenance|plans?|gold|silver)\b/, eat: new RegExp(`${WORTH.source}|\\b(gold|silver|a year|year(ly)?|annual(ly)?|on|under|which|have|level|for|sort|contracts?)\\b`, 'g'), say: r => r.fields.service_plan === 'None' ? `${r.title} has no service plan.` : `${r.title} has the ${r.fields.service_plan} service plan, worth ${usd(r.fields.service_value)} a year. It ends on ${prettyDate(r.fields.renewal_date)}.` },
      segment: { ask: /\b(industry|sector|segment|line of business|market|what (does|do) .* do\b|what business)/, eat: /\b(industry|sector|segment|line|business|market|do|does|in|work|operate)\b/g, say: r => `${r.title} is a ${r.fields.segment.toLowerCase()} customer.` },
      activity: { when: 1, ask: /\b(last|latest|recent(ly)?|when)\b.*\b(spoke|speak|spoken|talk(ed)?|contact(ed)?|touch|activity|hear(d)?|call(ed)?|met|reach(ed)?|deal(t)?|interact\w*|conversation|active)\b|\b(spoke|talked|contacted|heard from|in touch|activity)\b/, eat: /\b(last|latest|recent(ly)?|time|spoke|speak|spoken|talk(ed)?|contact(ed)?|touch|activity|hear(d)?|from|to|with|call(ed)?|met|reach(ed)?|any(one|body)|some(one|body)|interact\w*|conversation|active|logged|crm)\b/g, say: r => `The last activity with ${r.title} was on ${prettyDate(r.fields.last_activity)}.` }
    }
  },
  deal: {
    noun: /\b(deals?|won|signed|opportunit(y|ies)|pipeline|proposals?|sales?|contracts?|business|leads?|projects?)\b/g, one: 'deal', date: r => r.fields.close_date, amount: r => r.fields.amount,
    line: r => `${r.title}: ${usd(r.fields.amount)}, ${r.fields.stage.toLowerCase()}, ${r.fields.discount_pct ? `${r.fields.discount_pct}% discount, ` : ''}${r.fields.stage === 'Won' ? 'signed' : 'closing'} ${prettyDate(r.fields.close_date)}`,
    fields: {
      discount: { much: 1, ask: /\b(discounts?|% off|percent off|money off|reduction|markdown)\b/, eat: /\b(discounts?|off|percent(age)?|money|reduction|markdown|offer(ed|ing)?|give[ns]?|gave|giving|get(ting|s)?|got|promised?|receiv\w+|much|on|for|to|rate|level|quoted?|price|list)\b/g, say: r => `${r.title} has ${r.fields.discount_pct ? `${an(r.fields.discount_pct)} ${r.fields.discount_pct}% discount` : 'no discount'}.` },
      stage: { ask: /\b(stage|status|where (is|are|do)|how far|progress|won or lost|signed yet|closed yet)\b/, eat: /\b(stages?|status|where|far|along|progress|with|won|lost|signed|closed|stand(s|ing)?|at|in|we|on|sales)\b/g, say: r => `${r.title} is ${r.fields.stage === 'Won' ? `won, signed on ${prettyDate(r.fields.close_date)}` : `at the ${r.fields.stage.toLowerCase()} stage and should close on ${prettyDate(r.fields.close_date)}`}.` },
      won: { ask: /^(has|have|did|is|are|was)\b.*\b(sign(ed)?|won|win|closed?|agreed?|bought|accept(ed)?)\b/, eat: /\b(sign(ed)?|won|win|closed?|agreed?|bought|accept(ed)?|yet|already|with|us|off|on|to|for)\b/g, say: r => r.fields.stage === 'Won' ? `Yes. ${r.title} was signed on ${prettyDate(r.fields.close_date)}.` : `No. ${r.title} is still at the ${r.fields.stage.toLowerCase()} stage and should close on ${prettyDate(r.fields.close_date)}.` },
      closing: { when: 1, ask: /\b(when|what (date|day|month)|how soon)\b.*\b(clos\w+|sign(ed|ing|s)?|land|decid\w+|decision|win|won|complete[ds]?|agree[ds]?|start)\b/, eat: /\b(clos\w+|sign(ed|ing|s)?|land|decid\w+|decision|win|won|complete[ds]?|agree[ds]?|suppos\w+|expect\w*|due|plann\w+|set|mean\w*|likely|to|soon|month|with|us|order|form)\b/g, say: r => `${r.title} ${r.fields.stage === 'Won' ? 'was signed' : 'should close'} on ${prettyDate(r.fields.close_date)}.` },
      amount: { much: 1, ask: /\b(worth|value|big|size|how much|amount|total|price)\b/, eat: WORTH, say: r => `${r.title} is worth ${usd(r.fields.amount)}.` }
    }
  },
  invoice: {
    noun: /\b(invoices?|bills?|billed|payments?|balance|debts?|pay|paid|owe[ds]?|owing|unpaid|overdue|outstanding|chas(e|ing)( (for|up))? (money|payments?))\b/g, one: 'invoice', date: r => r.fields.due_date, amount: r => r.fields.amount,
    line: (r, asOf) => `${r.id} to ${r.title.replace('Invoice to ', '')}: ${/^[A-Z]{2}-/.test(r.fields.description) ? `${r.fields.qty} x ${r.fields.sku}` : r.fields.description[0].toLowerCase() + r.fields.description.slice(1)}, ${usd(r.fields.amount)}, ${r.fields.status === 'Paid' ? 'paid' : r.fields.due_date < asOf ? `${plural(daysBetween(r.fields.due_date, asOf), 'day')} late` : `due ${prettyDate(r.fields.due_date)}`}`,
    fields: {
      what: { ask: /\bwhat\b.*\b(invoice|bill|INV-\d+)\b.*\b(for|about|cover)\b|\bwhat did we (bill|invoice|charge)\b|\b(description|describe)\b/i, eat: /\b(for|about|cover(s|ing)?|bill(ed)?|invoice[ds]?|charge[ds]?|description|describe)\b/g, say: r => `${r.id} is for ${/^[A-Z]{2}-/.test(r.fields.description) ? `${r.fields.qty} x ${r.fields.sku}` : r.fields.description[0].toLowerCase() + r.fields.description.slice(1)}, ${usd(r.fields.amount)} in total.` },
      late: { ask: /\bhow (late|overdue|many days|long)\b|\bdays (late|overdue)\b/, eat: /\b(late|overdue|days?|long|been|with|pay(ing|ment)?|owing|owe[ds]?|unpaid|outstanding|past|due|their|behind)\b/g, say: (r, asOf) => r.fields.status === 'Paid' ? `${r.id} is paid.` : r.fields.due_date < asOf ? `${r.id} is ${plural(daysBetween(r.fields.due_date, asOf), 'day')} late. It was due on ${prettyDate(r.fields.due_date)} for ${usd(r.fields.amount)}.` : `${r.id} isn't late. It is due on ${prettyDate(r.fields.due_date)} for ${usd(r.fields.amount)}.` },
      paid: { ask: /^(has|have|did|is|are|was|were|do|does)\b.*\b(paid|pay|settled?|unpaid|outstanding|owe[ds]?|overdue|late)\b/, eat: /\b(paid|pay|settled?|unpaid|outstanding|owe[ds]?|overdue|late|their|us|been|for|bill)\b/g, say: (r, asOf, q) => {
        const paid = r.fields.status === 'Paid', late = !paid && r.fields.due_date < asOf, asksPaid = /\b(paid|pay|settled?)\b/.test(q), yes = asksPaid ? paid : /\b(late|overdue)\b/.test(q) ? late : !paid;
        return `${yes ? 'Yes' : 'No'}. ${r.id} for ${usd(r.fields.amount)} ${paid ? 'is paid' : late ? `is unpaid and ${plural(daysBetween(r.fields.due_date, asOf), 'day')} past due` : `is unpaid and due on ${prettyDate(r.fields.due_date)}`}.`;
      } },
      due: { when: 1, ask: /\b(when|what (date|day)|by when|deadline)\b/, need: /\b(due|invoices?|bills?|payments?|pay|deadline)\b/, not: /\bwill\b.*\bpay\b/, eat: /\b(due|pay|payable|deadline|by|have|has|to|suppos\w+)\b/g, say: r => `${r.id} for ${usd(r.fields.amount)} ${r.fields.status === 'Paid' ? 'is already paid. It was due' : 'is due'} on ${prettyDate(r.fields.due_date)}.` },
      amount: { much: 1, ask: /\b(how much|amount|worth|value|total|big|owe[ds]?|outstanding)\b/, eat: new RegExp(`${WORTH.source}|\\b(owe[ds]?|owing|outstanding|us|we|to|due|unpaid|invoice[ds]?|bill(ed)?)\\b`, 'g'), say: (r, asOf) => r.fields.status === 'Paid' ? `${r.title.replace('Invoice to ', '')} paid ${usd(r.fields.amount)} on ${r.id}.` : `${r.title.replace('Invoice to ', '')} owes ${usd(r.fields.amount)} on ${r.id}, ${r.fields.due_date < asOf ? `${plural(daysBetween(r.fields.due_date, asOf), 'day')} past due` : `due on ${prettyDate(r.fields.due_date)}`}.` }
    }
  },
  sales_order: {
    noun: /\b((sales |customer )?orders?|shipments?|deliver(y|ies)|goods|pumps?|units?|in production|shipped|promised|waiting( for| on)?|ordered|bought|buying|building|needs? to (ship|go out)|ship(s|ping)? (next|first))\b/g, one: 'sales order', date: r => r.fields.promised_date, amount: r => r.fields.amount,
    line: r => `${r.id} for ${r.title.replace('Sales order for ', '')}: ${r.fields.qty} x ${r.fields.sku}, ${usd(r.fields.amount)}, ${r.fields.status.toLowerCase()}, promised ${prettyDate(r.fields.promised_date)}`,
    fields: {
      shipped: { ask: /^(has|have|did|is|are|was|were)\b.*\b(ship(ped)?|sent|delivered?|dispatched|gone out|left)\b/, eat: /\b(ship(ped)?|sent|delivered?|dispatched|gone|go|out|left|pumps?|orders?|their|been|yet)\b/g, say: r => `${r.fields.status === 'Shipped' ? 'Yes' : 'No'}. ${r.id} for ${r.title.replace('Sales order for ', '')} ${r.fields.status === 'Shipped' ? 'has shipped' : `is ${r.fields.status.toLowerCase()}, promised for ${prettyDate(r.fields.promised_date)}`}.` },
      price: { much: 1, ask: /\bprice\b|\b(cost|charg\w*|pay|paid|paying)\b.*\b(per|each|pumps?|unit)\b|\bper (pump|unit)\b/, eat: new RegExp(`${WORTH.source}|\\b(unit|each|per|get(ting)?|got|gave|give[ns]?|pumps?|a|sell|sold|agree[ds]?|apiece|piece)\\b`, 'g'), say: r => `${r.title.replace('Sales order for ', '')} pays ${usd(r.fields.unit_price)} for each ${r.fields.sku} on ${r.id}.` },
      quantity: { many: 1, ask: /\bhow many\b/, need: /\b(pumps?|units?|items?|kits?|sets?|pieces?|ordered|order|building|making|bought|buy|(kx|mv)-\d+)\b/, not: /\borders\b/, eat: /\b(pumps?|units?|items?|kits?|sets?|seals?|magnets?|building|build|making|require[ds]?|pieces?|order(ed|ing)?|bought|buy(ing)?|want(s|ed)?|need(s|ed)?|get(ting)?|purchased?|tak(e|ing)|expect\w*|wait\w*|for|from|us|we|sell|sold|sending|send|deliver\w*|due|ship\w*|on)\b/g, say: (r, a, q, all, list) => { const part = list('product').find(p => p.id === r.fields.sku)?.fields.uses_component; return /\b(kits?|seals?|sets?|magnets?|parts?)\b/.test(q) && part ? `${r.id} for ${r.title.replace('Sales order for ', '')} needs ${r.fields.qty} x ${part}, one for each ${r.fields.sku}.` : `${r.title.replace('Sales order for ', '')} ordered ${r.fields.qty} x ${r.fields.sku} on ${r.id}.`; } },
      what: { ask: /\bwhat\b.*\b(order(ed)?|buy(ing)?|bought|get(ting)?|purchased?)\b|\bwhich (pumps?|products?|model|items?)\b/, eat: /\b(order(ed|ing)?|buy(ing)?|bought|get(ting)?|purchased?|pumps?|products?|models?|items?|from|us|is|of|did|for)\b/g, say: r => `${r.title.replace('Sales order for ', '')} ordered ${r.fields.qty} x ${r.fields.sku} for ${usd(r.fields.amount)} on ${r.id}, now ${r.fields.status.toLowerCase()}.` },
      amount: { much: 1, ask: /\b(how much|worth|value|total|big|amount)\b/, need: /\b(orders?|spend(ing)?|spent|bought|buy)\b/, eat: new RegExp(`${WORTH.source}|\\b(orders?|with|us|buy|bought|from|on)\\b`, 'g'), say: r => `${r.id} for ${r.title.replace('Sales order for ', '')} is worth ${usd(r.fields.amount)}: ${r.fields.qty} x ${r.fields.sku} at ${usd(r.fields.unit_price)}.` }
    }
  },
  purchase_order: {
    noun: /\b((purchase |supplier |incoming |open )?orders?|purchases?|on order|coming( in)?|incoming|inbound|kits?|parts?)\b/g, one: 'purchase order', date: r => r.fields.expected_date, amount: r => r.fields.amount,
    line: r => `${r.id} to ${r.title.replace('Purchase order to ', '')}: ${r.fields.qty} x ${r.fields.sku}, ${usd(r.fields.amount)}, ${r.fields.status.toLowerCase()}, expected ${prettyDate(r.fields.expected_date)}`,
    fields: {
      price: { much: 1, ask: /\b(how much|price|cost)\b.*\b(each|per|a|kits?|sets?|unit)\b/, eat: new RegExp(`${WORTH.source}|\\b(unit|each|per|a|kits?|sets?|seals?|magnets?|did|we|to|buy)\\b`, 'g'), say: r => `We pay ${usd(r.fields.unit_cost)} for each ${r.fields.sku} on ${r.id}, from ${r.title.replace('Purchase order to ', '')}.` },
      quantity: { many: 1, ask: /\bhow many\b/, need: /\b(coming|on order|ordered|incoming|arriv\w+|on the way|expect\w*|buy|bought|due)\b/, eat: /\b(on|the|way|order(ed)?|coming|in|incoming|arriv\w+|expect\w*|kits?|sets?|magnets?|seals?|parts?|units?|and|when|we|bought|buy|due|from)\b/g, say: r => `${r.fields.qty} x ${r.fields.sku} ${r.fields.qty === 1 ? 'is' : 'are'} on order from ${r.title.replace('Purchase order to ', '')}, expected on ${prettyDate(r.fields.expected_date)} on ${r.id}.` },
      amount: { much: 1, ask: /\b(how much|worth|value|total|amount)\b/, need: /\b(orders?|spend(ing)?|spent|buy|bought|owe)\b/, eat: new RegExp(`${WORTH.source}|\\b(orders?|with|buy|bought|from|on|owe|we|to)\\b`, 'g'), say: r => `${r.id} to ${r.title.replace('Purchase order to ', '')} is worth ${usd(r.fields.amount)}: ${r.fields.qty} x ${r.fields.sku} at ${usd(r.fields.unit_cost)}.` }
    }
  },
  product: {
    noun: /\b(products?|items?|parts?|pumps?|kits?|components?|sets?|stock|inventory|models?|skus?)\b/g, one: 'item', date: () => '', amount: r => r.fields.on_hand,
    line: r => `${r.id}, ${r.title.replace(r.id + ' ', '')}: ${r.fields.on_hand} in stock, reorder point ${r.fields.reorder_point}${r.fields.list_price ? `, list price ${usd(r.fields.list_price)}` : ''}`,
    fields: {
      cost: { much: 1, ask: /\bunit costs?\b|\b(cost|pay|paid)\b.*\b(us|we|make|build|produce)\b|\b(we|us)\b.*\b(cost|pay|paid|spend|spent)\b|\b(production|purchase|manufactur\w+) (cost|price)\b/, eat: /\b(units?|costs?|us|we|to|make|making|build|produce|production|purchase|manufactur\w+|pay|paid|spend|spent|on|price|for|each|a|per|kits?|sets?|pumps?|one|seals?|magnets?)\b/g, say: r => `${r.id} costs us ${usd(r.fields.unit_cost)} a unit.` },
      price: { much: 1, not: /\bspen[dt]\b/, ask: /\b(price[ds]?|cost|sell(ing)?|charge|how much)\b/, eat: new RegExp(`${WORTH.source}|\\b(list(ed)?|sell(ing)?|sold|retail|catalogue|standard|normal|each|per|unit|a|pumps?|kits?|sets?|seals?|buy)\\b`, 'g'), say: r => r.fields.list_price ? `The list price of ${r.id} is ${usd(r.fields.list_price)}.` : `${r.id} has no list price. It costs us ${usd(r.fields.unit_cost)} a unit.` },
      reorder: { ask: /\b(re-?order|minimum stock|safety stock|order more)\b/, not: /\b(which|what|any) (items?|products?|parts?)\b|\bbelow\b/, eat: /\b(re-?order(ing)?|points?|levels?|minimum|safety|stock|order|more|when|should|we|at|for|kits?|sets?|pumps?|seals?|magnets?)\b/g, say: r => `The reorder point of ${r.id} is ${r.fields.reorder_point}. There are ${r.fields.on_hand} in stock${r.fields.on_hand < r.fields.reorder_point ? ', so it is time to order' : ''}.` },
      uses: { ask: /\b(use[sd]?|need(s|ed)?|require[sd]?|go(es)? in(to)?|contain(s|ed)?|component|fit(s|ted)?|inside|take[sn]?|part of)\b/, eat: /\b(use[sd]?|need(s|ed)?|require[sd]?|go(es)?|in(to|side)?|contain(s|ed)?|components?|fit(s|ted)?|take[sn]?|seals?|kits?|parts?|pumps?|products?|models?|magnets?|sets?|which|for|made|with|of|type|have|has)\b/g, say: (r, asOf, q, all) => {
        const users = all.filter(p => p.fields.uses_component === r.id);
        return r.fields.uses_component ? `Each ${r.id} uses one ${r.fields.uses_component}, ${all.find(p => p.id === r.fields.uses_component)?.title.toLowerCase().replace(/\b(kx|mv)-/g, x => x.toUpperCase()) || 'a component'}.` : users.length ? `${r.id} goes into the ${and(users.map(u => u.id))}.` : '';
      }, cites: (r, all) => [r, ...all.filter(p => p.fields.uses_component === r.id)] },
      stock: { many: 1, not: /\b(coming|on order|incoming|arriv\w*|ordered)\b/, ask: /\b(how many|stock|inventory|on hand|available|have|left|ready|warehouse|any|enough|spare|shelf)\b/, eat: /\b(stock(ed)?|inventory|on|hand|available|availability|have|got|left|remain\w*|ready|to|go|ship|sell|in|the|warehouse|any|enough|spare|shelf|shelves|store|storage|pumps?|kits?|sets?|seals?|magnets?|units?|we|are|there|level|sitting)\b/g, say: r => r.fields.on_hand ? `We have ${r.fields.on_hand} ${r.id} in stock, ${r.fields.on_hand < r.fields.reorder_point ? 'below' : 'above'} the reorder point of ${r.fields.reorder_point}.` : `No. There are none in stock: 0 ${r.id} on hand, and the reorder point is ${r.fields.reorder_point}.` }
    }
  },
  supplier: {
    noun: /\b(suppliers?|vendors?)\b/g, one: 'supplier', date: () => '', amount: () => 0,
    line: r => `${r.title}: ${r.fields.supplies ? `supplies ${and(r.fields.supplies.split(';'))}` : 'supplies nothing yet'}, phone ${r.fields.contact_phone}`,
    fields: {
      phone: { not: /\bwho\b/, ask: /\b(phone|telephone|number|call|ring|reach|contact)\b/, eat: /\b(phone|telephone|numbers?|call|ring|reach|contact|on|file|for|to|details?|how|can|get|hold|of|touch|in)\b/g, say: r => `The phone number on file for ${r.title} is ${r.fields.contact_phone}.` },
      domain: { ask: /\b(domain|email address|real email|genuine|website)\b/, eat: /\b(domains?|e-?mails?|address(es)?|real|genuine|website|correct|official|for|on|file|used?)\b/g, say: r => `The email domain on file for ${r.title} is ${r.fields.email_domain}.` },
      supplies: { ask: /\b(suppl(y|ies)|sell(s)?|make[s]?|provide[s]?|buy|get|deliver[s]?|come[s]? from|source)\b/, eat: /\b(suppl(y|ies)|sells?|makes?|provides?|buy|get|delivers?|comes?|from|for|us|we|source|do|does|which|parts?|products?|items?|the|our|seals?|kits?|magnets?|sets?|company)\b/g, say: (r, a, q, all, list) => r.fields.supplies ? `${r.title} supplies ${and(r.fields.supplies.split(';').map(s => { const p = list('product').find(x => x.id === s); return p ? `${s} (${p.title.toLowerCase().replace(/\b(kx|mv)-/g, x => x.toUpperCase())})` : s; }))}.` : `${r.title} doesn't supply anything yet.` }
    }
  },
  email: {
    noun: /\b(e-?mails?|messages?|mails?|inbox|wrote|written|write|correspondence)\b/g, one: 'email', date: r => r.date, amount: () => 0,
    line: r => `${r.fields.from.replace(/ <.*/, '')} on ${prettyDate(r.date)}, "${r.title}"`,
    fields: {}
  }
};
const CANT = { invoice: 'invoices', deal: 'deals', purchase_order: 'purchase orders', supplier: 'supplier records' };
const TEAM = { invoice: 'The finance team', deal: 'Sales and finance', purchase_order: 'Operations and finance', supplier: 'Operations and finance' };

// "January", "next month", "before 15 February", "this quarter" as a range of dates.
export function periodIn(q, asOf) {
  const [y, m] = asOf.split('-').map(Number), pad = n => String(n).padStart(2, '0');
  const month = (yy, mm) => { const n = yy * 12 + mm - 1, a = Math.floor(n / 12), b = n % 12 + 1; return [`${a}-${pad(b)}-01`, addDays(`${b === 12 ? a + 1 : a}-${pad(b % 12 + 1)}-01`, -1)]; };
  const quarter = n => { const s = Math.floor((m - 1) / 3) * 3 + 1 + n * 3; return [month(y, s)[0], month(y, s + 2)[1]]; };
  const shift = { next: 1, last: -1, previous: -1, this: 0, current: 0, coming: 1 };
  let hit = q.match(/\b(next|last|this|previous|current|coming) (week|month|quarter|year)\b/);
  if (hit) {
    const n = shift[hit[1]], monday = addDays(asOf, -((new Date(asOf).getUTCDay() + 6) % 7));
    const range = hit[2] === 'month' ? month(y, m + n) : hit[2] === 'quarter' ? quarter(n) : hit[2] === 'year' ? [`${y + n}-01-01`, `${y + n}-12-31`] : [addDays(monday, 7 * n), addDays(monday, 7 * n + 6)];
    return { from: range[0], to: range[1], text: hit[0] };
  }
  hit = q.match(new RegExp(`\\b(?:(\\d{1,2})(?:st|nd|rd|th)?(?: of)? )?(${MONTH.join('|')}|${MONTH.map(x => x.slice(0, 3)).filter(x => x !== 'may').join('|')}|sept)\\b(?: (\\d{1,2})(?:st|nd|rd|th)?\\b)?(?:,? (\\d{4}))?`));
  const year = q.match(/\b(?:in|during|for) (20\d\d)\b/);
  if (!hit && year) return { from: `${year[1]}-01-01`, to: `${year[1]}-12-31`, text: year[0] };
  if (!hit || (hit[2] === 'may' && !/\b(in|of|by|before|after|since|until|during|for|\d) ?may\b/.test(q))) return null;
  const mm = MONTH.findIndex(x => x.startsWith(hit[2].slice(0, 3))) + 1, d = Number(hit[1] || hit[3] || 0);
  const yy = Number(hit[4]) || [y - 1, y, y + 1].sort((a, b) => Math.abs(a * 12 + mm - y * 12 - m) - Math.abs(b * 12 + mm - y * 12 - m) || b - a)[0];
  let [from, to] = d ? [`${yy}-${pad(mm)}-${pad(d)}`, `${yy}-${pad(mm)}-${pad(d)}`] : month(yy, mm);
  const lead = q.slice(0, hit.index).match(/\b(before|by|until|after|since|from)( the)?( end of| start of)?( the)? ?$/);
  if (lead) {
    if (/before/.test(lead[1])) { to = addDays(from, -1); from = '0000'; } else if (/by|until/.test(lead[1])) from = '0000';
    else if (lead[1] === 'after') { from = addDays(to, 1); to = '9999'; } else to = '9999';
  }
  return { from, to, text: (lead ? lead[0] : '') + hit[0] };
}

const CONDITIONS = {
  account: [[/\bgold\b/, r => r.fields.service_plan === 'Gold'], [/\bsilver\b/, r => r.fields.service_plan === 'Silver'],
    [/\b(no|without|not have|not on|lack\w*|don't have|do not have|haven't got)\b.*?\b(service |support )?(plans?|contracts?)\b/, r => r.fields.service_plan === 'None'], [/\b((with|have|has|on|got) )?(an? |any )?(service|support) (plans?|contracts?)\b/, r => r.fields.service_plan !== 'None']],
  deal: [[/\b(open|active|live|ongoing|outstanding|still open|unsigned|not (yet )?(won|signed|closed)|in the pipeline|pipeline|working on|in progress)\b/, r => !closed(r)], [/\b(won|win|wins|winning|signed|closed(?! yet)|landed|sold)\b/, r => r.fields.stage === 'Won'], [/\b(lost|lose)\b/, r => r.fields.stage === 'Lost'],
    [/\b(in |under |at )?negotiat\w+\b/, r => r.fields.stage === 'Negotiation'], [/\b(at |in )?(the )?proposal( stage)?\b/, r => r.fields.stage === 'Proposal'], [/\b(in |being )?qualif\w+\b/, r => r.fields.stage === 'Qualification'], [/\bnot (yet )?started\b/, r => r.fields.stage === 'Not started'],
    [/\b(no|without( an?)?|missing( an?)?) (sales )?orders?\b|\b(not|never|nobody|no one)\b.*\b(entered|handed over|in the erp|processed)( in(to)? the erp)?\b/, r => r.fields.stage === 'Won' && !r.fields.erp_order], [/\b(no|without( an?)?) discounts?\b/, r => !r.fields.discount_pct], [/\b(have|has|with|got|given|gave|offered) (an? |any )?discounts?\b/, r => r.fields.discount_pct > 0]],
  invoice: [[/\b(overdue|past due|late|chas(e|ing)|outstanding and late|not paid on time)\b/, (r, d) => r.fields.status === 'Unpaid' && r.fields.due_date < d], [/\b(unpaid|outstanding|open|not (been |yet )*paid|n't (been )?paid|still (owed|to be paid)|waiting for|owe[ds]?|owing)\b/, r => r.fields.status === 'Unpaid'], [/\b(paid|settled)\b/, r => r.fields.status === 'Paid'], [/\bnot (yet )?due\b/, (r, d) => r.fields.status === 'Unpaid' && r.fields.due_date >= d]],
  sales_order: [[/\b(late|delayed|slipping|behind( schedule)?|(at )?risk\w*|in trouble|miss\w*( (its|their) dates?)?|not on time)\b/, (r, d, risky) => risky.has(r.id)], [/\b(not (yet )?shipped|n't shipped|unshipped|open|outstanding|still to (ship|deliver|go out)|to (ship|deliver)|waiting|not (yet )?delivered)\b/, r => r.fields.status !== 'Shipped'], [/\b(shipped|sent out|gone out|delivered|dispatched|completed?)\b/, r => r.fields.status === 'Shipped'],
    [/\b(in production|being (built|made)|building|making|under construction)\b/, r => r.fields.status === 'In production'], [/\b(scheduled|planned|not started)\b/, r => r.fields.status === 'Scheduled']],
  purchase_order: [[/\b(open|outstanding|on order|coming|incoming|waiting|expect\w*|arriv\w+)\b/, r => r.fields.status === 'Open'], [/\b(late|overdue|delayed)\b/, (r, d) => r.fields.expected_date < d]],
  product: [[/\b(below|under|beneath)( the| their| its)?( re-?order)?( points?| levels?| minimum)?\b(?! ?\$?\d)|\b(running|run|low|short)( (low|out|short))?( (on|of|in))?( stock)?\b|\bneed(s)? (re-?ordering|to be (re-?)?ordered|restocking)\b|\b(re-?order|restock)\b/, r => r.fields.on_hand < r.fields.reorder_point], [/\bout of stock\b|\bnone left\b|\bsold out\b/, r => !r.fields.on_hand], [/\bpumps?\b/, r => r.fields.kind === 'pump'], [/\b(components?|parts?|kits?)\b/, r => r.fields.kind === 'component']],
  supplier: [[/\b(not? (supply|supplying)|supply(ing)? nothing|nothing)\b/, r => !r.fields.supplies]], email: []
};
const DATED = {
  account: /\b(renew\w*|end(s|ing)?|expir\w+|run(s|ning)? out|up)\b/g, deal: /\b(clos\w+|sign(ed|ing)?|due|land(ing)?|expect\w*|decid\w+|won|win)\b/g, invoice: /\b(due|pay(able)?|expect\w*)\b/g,
  sales_order: /\b(due|promised|deliver\w*|ship\w*|go(ing)? out|leave|expect\w*|scheduled|planned)\b/g, purchase_order: /\b(due|arriv\w+|expect\w*|com(e|ing)|deliver\w*|land)\b/g, email: /\b(sent|received|came|come|arriv\w+|got|get)\b/g, product: /(?!)/g, supplier: /(?!)/g
};
const MOST = /\b(biggest|largest|highest|most expensive|most valuable|most|greatest|top|best|main|longest|dearest|priciest)\b/, LEAST = /\b(smallest|lowest|cheapest|least expensive|least valuable|least|fewest|shortest|tiniest)\b/;
const SOON = /\b(next|soonest|earliest|first|oldest)\b/, RECENT = /\b(latest|last|most recent(ly)?|newest|recent(ly)?)\b/;

export function facts(brain, user, question, products) {
  const asOf = brain.asOf, list = type => brain.list(user, type).rows;
  const companies = brain.companiesIn(question), people = brain.peopleIn(user, question);
  const ids = idsIn(question);
  let base = ` ${question.toLowerCase().replace(/[’`]/g, "'").replace(/(\w)'s\b/g, '$1').replace(/n't\b/g, ' not').replace(/\bcannot\b/g, 'can not').replace(/[?!.,;:"()](?!\d)/g, ' ').replace(/,(?=\d{3})/g, '').replace(/\s+/g, ' ')} `;
  for (const c of companies) base = base.replace(new RegExp(`\\b(${nameTokens(c.name).join('|')})(s'|')?(?= )`, 'g'), ' ');
  const named = [...companies, ...people.filter(p => p.company && !companies.includes(p.company)).map(p => p.company)];
  const eatPeople = s => people.reduce((t, p) => t.replace(new RegExp(`\\b(${p.name.toLowerCase().split(' ').join('|')})\\b`, 'g'), ' '), s);
  const itemWords = products.flatMap(p => [p.id.toLowerCase(), ...tokens(p.title)]).concat(ids.map(i => i.toLowerCase()));
  // The words nobody has accounted for yet.
  const left = s => [...new Set(tokens(ids.reduce((t, id) => t.replaceAll(id.toLowerCase(), ' '), s)))].filter(t => !FILLER.has(t) && !itemWords.includes(t));

  const linked = type => {
    let rows = list(type);
    if (ids.length) { const own = rows.filter(r => ids.includes(r.id)); if (own.length) return own; }
    if (named.length) rows = rows.filter(r => r.companies.some(id => named.some(c => c.id === id)));
    if (type === 'email' && people.length) { const own = rows.concat(list(type).filter(r => !rows.includes(r))).filter(r => people.some(p => r.fields.from.startsWith(p.name))); if (own.length) return own; }
    if (type === 'email' && companies.length && /\b(from|sent|send|write|wrote|written)\b/.test(base)) rows = rows.filter(r => companies.some(c => r.fields.from.includes(`@${c.domain}>`)));
    if (products.length && type === 'account') {   // customers who bought it, or signed for it
      const buyers = new Set([...list('sales_order').filter(o => products.some(p => p.id === o.fields.sku)), ...list('deal').filter(d => d.fields.stage === 'Won' && products.some(p => d.refs.includes(p.id)))].flatMap(r => r.companies));
      rows = rows.filter(r => buyers.has(r.id));
    }
    if (products.length && !['account', 'email', 'supplier'].includes(type)) rows = rows.filter(r => type === 'product' ? products.includes(r) : products.some(p => p.id === r.fields.sku || (type === 'sales_order' && list('product').find(x => x.id === r.fields.sku)?.fields.uses_component === p.id) || (type === 'deal' && r.refs.includes(p.id))));
    if (products.length && type === 'supplier') rows = rows.filter(r => products.some(p => r.fields.supplies.split(';').includes(p.id)));
    return rows;
  };
  // Words such as "phase 2" or "spare parts" that single out records by their own text.
  const narrow = (rows, rest, type, titles) => {
    let words = left(rest);
    if (!words.length || !rows.length) return { rows, words };
    const has = new Map(rows.map(r => [r, new Set(tokens(titles && type !== 'account' ? `${r.title} ${r.fields.description || ''}` : type === 'email' ? `${r.title} ${r.text.split('\n\n').slice(1).join(' ')}` : `${r.title} ${r.text}`))]));
    for (const w of [...words]) {
      const hit = rows.filter(r => has.get(r).has(w));
      if (hit.length) { rows = hit; words = words.filter(x => x !== w); }
    }
    return { rows, words };
  };
  const warn = rows => brain.signalsFor(user).find(s => rows.some(r => s.evidence[0] === r.id || (r.type !== 'account' && r.type !== 'product' && s.evidence.slice(0, 2).includes(r.id))));
  const reply = (lead, bullets = [], next = '') => [lead, bullets.map(b => '- ' + b).join('\n'), next && `**Next step:** ${next}`].filter(Boolean).join('\n\n');
  const eat = (s, ...res) => res.filter(Boolean).reduce((t, re) => t.replace(re.global ? re : new RegExp(re.source, 'g'), ' '), s);
  const line = r => `${TYPES[r.type].line(r, asOf)} ${cite(r)}`;

  // A record number on its own, or "what is SO-2058"
  // What to do about something is a finding's job.
  if (/\bwe (tell|told|promised?|say|said)\b/.test(base) && named.length) return '';
  if (/\bdo about\b|\bto do\b|\bnext steps?\b/.test(base)) return '';

  // "Who is Omar?" and "what's Omar's job?"
  if (people.length === 1 && /\b(who|job|role|title|position|works?|do(es)?)\b/.test(base) && !left(eat(eatPeople(base), /\b(who|job|role|title|position|works?|working|company|for|at|from|with|person)\b/)).length) {
    const p = people[0], acc = list('account').find(a => a.fields.contact.startsWith(p.name)), mail = list('email').find(m => m.fields.from.startsWith(p.name));
    if (p.staff) return reply(`${p.name} is our ${p.title.toLowerCase()}.`);
    if (acc) return reply(`${p.name} is ${acc.fields.contact.split(', ')[1]} at ${acc.title}. ${cite(acc)}`, [`${acc.fields.owner} looks after the account ${cite(acc)}`]);
    if (mail) return reply(`${p.name} works for ${p.company.name} and wrote to us on ${prettyDate(mail.date)}. ${cite(mail)}`);
  }

  // "What does Aldine want?" is answered with their latest email, or the latest one about the thing asked.
  if (named.length === 1 && /\bwhat (do|does|did|has|is|have)\b.*\b(say|said|want(ed)?|need(ed)?|ask(ed|ing)?|writ(e|ten)|wrote|after|request(ed)?|tell|told)\b/.test(base)) {
    const words = left(eat(eatPeople(base), /\b(say|said|want(ed)?|need(ed)?|ask(ed|ing)?|writ(e|ten)|wrote|request(ed)?|tell|told|after|last|latest|email|from|us|for|about|to|pumps?|orders?|deals?)\b/));
    const by = list('email').filter(r => (people.length ? people.some(p => r.fields.from.startsWith(p.name)) : r.fields.from.includes(`@${named[0].domain}>`)) && words.every(w => tokens(`${r.title} ${r.text}`).includes(w))).sort((a, b) => b.date.localeCompare(a.date));
    if (by.length) return reply(`${wrote(by[0])} ${cite(by[0])}`, by.slice(1, 3).map(r => `${wrote(r)} ${cite(r)}`));
  }

  const plain = ids.length && !/\b(how|when|who|where|why|uses?|parts?|com(e|ing)|cost|price)\b/.test(base) && !left(eat(base, /\b(what|who|about|order|invoice|deal|email|document|purchase|sales|summary|describe|explain|status)\b/)).length;
  if (plain) {
    const rows = products.length && !products.some(p => ids.includes(p.id)) ? products : ids.map(id => brain.record(user, id)).filter(Boolean);
    if (rows.length) {
      const w = warn(rows);
      return reply(rows.map(r => `${TYPES[r.type]?.line ? line(r) : `${r.title}. ${r.text} ${cite(r)}`}`.replace(/( \[\[)/, '.$1')).join(' '), rows.length === 1 && rows[0].type === 'email' ? [`"${rows[0].text.split('\n\n').slice(1).join(' ').replace(/\s+/g, ' ')}" ${cite(rows)}`] : w ? [`${w.title}. ${w.detail} ${cite(w.evidence)}`] : [], w?.action);
    }
    return ids.length === 1 ? `I can't see a record with the number ${ids[0]}. It may not exist, or it may be outside your access.` : '';
  }

  // The late charge on an order is worked out by the late-order finding.
  if (/\blate (charge|fee)s?\b|\blate\b.*\bcost us\b/.test(base) && (named.length || ids.length)) {
    const late = brain.signalsFor(user).find(s => s.kind === 'Late order' && /late charge/.test(s.detail) && (ids.length ? s.evidence.some(id => ids.includes(id)) : named.some(c => s.companies.includes(c.id))));
    if (late && /\b(how much|what (will|would|does)|amount|cost|on|for)\b/.test(base) && !/\b(rate|percent\w*|cap|maximum|contract|terms?)\b/.test(base)) return reply(`${late.detail} ${cite(late.evidence)}`, [], late.action);
  }

  // Reasons, rules and speed are written in sentences, not in fields.
  if (/^ (can|could|should|may|shall) (i|we) (?!see|get|have)/.test(base) || /\b(why|how come|how (quick|fast|often|soon)\w*|what happens|must|if|allowed|policy|rules?|permitted|approv\w+|should (i|we)|how (do|can|should) (i|we)(?! (reach|contact|call|get)))\b/.test(base) && !/\bwithout\b.*\bapproval\b|\bwho should (i|we) (call|contact|talk|speak|ask)\b/.test(base)) return '';
  const period = periodIn(base, asOf);
  const many = /\bhow many\b|\bnumber of\b|\bcount\b/.test(base), total = /\b(total|sum|combined|altogether|in all|add up|overall|how much)\b/.test(base), average = /\b(average|mean|typical)\b/.test(base);
  const top = base.match(/\b(?:top|biggest|largest|smallest|highest|lowest|latest|next|oldest|last) (\d+|two|three|four|five)\b/) || base.match(/\b(\d+|two|three|four|five) (?:biggest|largest|smallest|highest|lowest|latest|next|oldest|cheapest|most)\b/), most = MOST.test(base), least = LEAST.test(base);
  const undated = period ? base.replace(period.text, ' ') : base, soon = SOON.test(undated), recent = RECENT.test(undated);   // the "next" in "next year" is no ranking
  const wantsList = /\b(which|list|show|who are|what are|all|every|any|names? of)\b/.test(base) || /^ (what|who|whose|do we have|are there)\b/.test(base);
  const limit = base.match(/\b(over|above|more than|greater than|bigger than|larger than|higher than|exceed\w*|at least|under|below|less than|smaller than|lower than|cheaper than|at most|up to)\s+\$?(\d[\d.]*)\s?(k|m|thousand|million|%|percent)?(?= )/);

  // ---- One field of one record, or of a few ----
  const options = [];
  for (const [type, t] of Object.entries(TYPES)) {
    const base2 = eatPeople(base);
    const noun = eat(base2, t.noun) !== base2, link = linked(type);
    if (!link.length) continue;
    for (const [key, f] of Object.entries(t.fields)) {
      if (!f.ask.test(base.trim()) || (f.need && !f.need.test(base)) || f.not?.test(base)) continue;
      if (/\b(when|how long)\b/.test(base) && !f.when && !many && key !== 'late') continue;
      const rest = eat(base2, t.noun, f.eat, type === 'account' && key !== 'activity' ? PLAN : null);
      const { rows: all, words } = narrow(link, rest, type, true);
      const rows = all;
      if (words.length || !rows.length || rows.length > 3) continue;
      if (!named.length && !ids.length && !products.length && rows.length === link.length) continue;   // nothing says which record is meant
      const fit = (f.when && /\b(when|what (date|day|month)|by when|how soon)\b/.test(base)) || (f.who && /\bwho\b/.test(base)) || (f.much && /\bhow (much|big)\b|\b(price|cost|worth|value)\b/.test(base)) || (f.many && many);
      options.push({ type, key, f, rows, score: (key === 'contact' && left(base).some(w => tokens(rows[0].fields.contact.split(', ')[1]).includes(w)) ? 3 : 0) + (noun ? 2 : 0) + (fit ? 1.5 : 0) + (rows.length === 1 ? 0.5 : 0) + (ids.length && ids.includes(rows[0].id) ? 3 : 0) + (type === 'product' && products.length && !named.length ? 2 : 0) + (type === 'supplier' && named.some(c => c.kind === 'supplier') ? 1 : 0) + (type === 'account' && /\b(service|support|maintenance) (plan|contract|agreement)|\brenew/.test(base) ? 2.5 : 0) + (type === 'purchase_order' && key === 'quantity' ? 2.5 : 0) + (type === 'invoice' && /\b(pay|paid|owe[ds]?|owing)\b/.test(base) ? 2 : 0) });
    }
  }
  const pick = options.sort((a, b) => b.score - a.score)[0];
  const table = tableAnswer();
  const specific = named.length || ids.length || products.length;
  if (pick && !(table && !ids.length && (most || least || recent || soon || !specific || (table.sure && pick.rows.length > 1)))) {
    const all = pick.type === 'product' ? list('product') : pick.rows;
    const said = pick.rows.map(r => ({ r, text: pick.f.say(r, asOf, base, all, list) })).filter(x => x.text);
    if (said.length) {
      const [head, ...more] = said, cites = x => cite(pick.f.cites ? pick.f.cites(x.r, all) : x.r);
      const w = ['deal', 'invoice'].includes(pick.type) || (pick.type === 'account' && ['renewal', 'activity', 'plan'].includes(pick.key)) || (pick.type === 'sales_order' && pick.key === 'price') ? warn(pick.rows) : null;
      const bullets = [pick.f.extra && `${pick.f.extra(head.r)} ${cite(head.r)}`, w && `${w.title}. ${w.detail} ${cite(w.evidence)}`];
      if (pick.type === 'product' && pick.key === 'stock') for (const o of list('purchase_order').filter(o => o.fields.status === 'Open' && pick.rows.some(p => p.id === o.fields.sku))) {
        const late = brain.signalsFor(user).find(s => s.id === 'po-date:' + o.id);
        bullets.push(`${o.fields.qty} more ${o.fields.sku} on order for ${prettyDate(o.fields.expected_date)} ${cite(o)}${late ? `. ${late.title} ${cite(late.evidence[1])}` : ''}`);
      }
      if (pick.type === 'product' && pick.key === 'price') for (const d of list('document').filter(d => d.fields.price_sku && pick.rows.some(p => p.id === d.fields.price_sku) && d.title.includes('Fixed price'))) bullets.push(`${d.fields.price_customer} pays a fixed ${usd(d.fields.price_unit)} ${cite(d)}`);
      return reply(`${head.text} ${cites(head)}`, [...more.map(x => `${x.text} ${cites(x)}`), ...bullets].filter(Boolean), w?.action);
    }
  }
  if (table) return table.text;

  // "What is due on 15 January?" looks across orders, purchases, invoices and deals
  if (period && !specific && /\b(due|happening|happens|expected|coming up|scheduled|planned|deadlines?)\b/.test(base) && !left(eat(base.replace(period.text, ' '), /\b(due|happening|happens|expected|coming|up|scheduled|planned|deadlines?|what|anything|in|on)\b/)).length) {
    const rows = ['sales_order', 'purchase_order', 'invoice', 'deal'].flatMap(t => list(t).filter(r => { const d = TYPES[t].date(r); return d >= period.from && d <= period.to && !['Shipped', 'Paid', 'Won'].includes(r.fields.status || r.fields.stage); })).sort((a, b) => TYPES[a.type].date(a).localeCompare(TYPES[b.type].date(b)));
    if (rows.length) return reply(`${plural(rows.length, 'thing')} ${rows.length === 1 ? 'is' : 'are'} due: ${and(rows.slice(0, 5).map(r => `${r.type === 'deal' ? r.title : r.id} on ${prettyDate(TYPES[r.type].date(r))}`))}.`, rows.slice(0, 10).map(line));
    return 'Nothing you can read has a date in that period.';
  }

  // The part or pump itself
  if (products.length && products.length < 4 && !named.length && /\bwh(at|ich)\b/.test(base) && !left(eat(base, TYPES.product.noun, /\b(sku|part number|called)\b/)).length) return reply(products.map(line).join('. ').replace(/ \[\[/g, '. [[').replace(/\]\]\. /g, ']] '));

  // Quantities a customer signed for, when no order has been entered yet
  if (many && named.length && /\b(pumps?|units?|ordered|buy|bought)\b/.test(base) && !list('sales_order').some(o => o.companies.includes(named[0].id))) {
    const deals = linked('deal').map(d => ({ d, m: d.fields.note.match(/(\d+) x ([A-Z]{2}-\d+)/) })).filter(x => x.m);
    const w = warn(deals.map(x => x.d));
    if (deals.length && !left(eat(eatPeople(base), TYPES.sales_order.noun, TYPES.sales_order.fields.quantity.eat)).length) return reply(deals.map(({ d, m }) => `${d.fields.customer} signed for ${m[1]} x ${m[2]}, worth ${usd(d.fields.amount)}. ${cite(d)}`).join(' '), w ? [`${w.title}. ${w.detail} ${cite(w.evidence)}`] : [], w?.action);
  }
  return '';

  // ---- Lists, counts, totals and rankings ----
  function tableAnswer() {
    let best = null;
    const risky = new Set(brain.signalsFor(user).filter(s => /^(shortage|promise):/.test(s.id)).flatMap(s => s.evidence.slice(0, 2)));
    for (const [type, t] of Object.entries(TYPES)) {
      const readable = list(type);
      let rest = eatPeople(base);
      const noun = eat(rest, t.noun) !== rest;
      if (!noun) continue;
      if (type === 'sales_order' && (/\b(purchase|supplier|incoming|on order|coming)\b/.test(base) || (named.length && named.every(c => c.kind === 'supplier')))) continue;
      if (type === 'purchase_order' && !/\b(purchase|supplier|incoming|on order|coming|inbound|arriv\w*)\b/.test(base) && !named.some(c => c.kind === 'supplier')) continue;
      if (type === 'deal' && /\b(sales? orders?|contracts?|business|leads?)\b/.test(base) && !/\bdeals?|pipeline|won\b/.test(base)) continue;
      if (type === 'sales_order' && !/\b(orders?|shipments?|deliver(y|ies)|in production|shipped|promised|needs? to (ship|go out)|ship(s|ping)? (next|first))\b/.test(base) && !(products.length && /\b(waiting|ordered|bought|buying)\b/.test(base))) continue;
      if (type === 'purchase_order' && !/\b(orders?|purchases?)\b/.test(base)) continue;
      if (/\bwhen\b/.test(base) && !(most || least || soon || recent)) continue;
      if (type === 'product' && named.length) continue;
      if (type === 'account' && /\b(sales|customer) orders?\b/.test(base)) continue;
      let rows = linked(type), sure = 0;
      if (!rows.length && readable.length && named.length) continue;
      for (const [re, keep] of CONDITIONS[type]) if (re.test(rest)) {
        const next = eat(rest, re);
        if (type === 'product' && products.length) continue;
        rows = rows.filter(r => keep(r, asOf, risky)); rest = next; sure++;
      }
      if (type === 'invoice' && /\b(owe|owes|owed)\b/.test(base)) sure++;
      if (limit) {
        const n = Number(limit[2]) * ({ k: 1e3, thousand: 1e3, m: 1e6, million: 1e6 }[limit[3]] || 1), up = !/^(under|below|less|smaller|lower|cheaper|at most|up to)/.test(limit[1]), equal = /^(at|up)/.test(limit[1]);
        const get = /%|percent/.test(limit[3] || '') || /\bdiscount/.test(base) ? r => r.fields.discount_pct : /sales_order|purchase_order/.test(type) && n < 1000 ? r => r.fields.qty : type === 'product' && /\b(price|cost|\$)/.test(base) ? r => r.fields.list_price : t.amount;
        rows = rows.filter(r => { const v = Number(get(r) || 0); return up ? v > n || (equal && v === n) : v < n || (equal && v === n); });
        rest = rest.replace(limit[0], ' ').replace(/\bdiscounts?\b/g, ' '); sure++;
      }
      if (period && t.date(readable[0] || { fields: {} }) !== undefined && !['product', 'supplier'].includes(type)) {
        rows = rows.filter(r => { const d = t.date(r); return d && d >= period.from && d <= period.to; });
        rest = eat(rest.replace(period.text, ' '), DATED[type]); sure++;
      }
      const ranked = most || least || soon || recent;
      const money = eat(rest, WORTH) !== rest;
      rest = eat(rest, t.noun, WORTH, MOST, LEAST, SOON, RECENT, /\b(top \w+|expensive|valuable|which|list|show|how many|number|count|of|average|mean|typical|two|three|four|five|\d(?= )|us|we|with|by|value|size|and|their|do|does|there|industry|sector|segment|business|market|working|ship|sales)\b/);
      if (ranked) rest = eat(rest, DATED[type], /\b(discounts?|stock|prices?|contact(ed)?|spoke(n)?|talk(ed)?|quiet(est)?|hear(d)?|active|longest|time|from|money|late|not|yet|pay(ing|er)?|spend(ing)?|order(s|ed)?|buy(s|er)?)\b/);
      if (type === 'email') rest = eat(rest, /\b(about|regarding|from|came|come|in|received?|sent|got|get|mention\w*|say(s|ing)?|said|did|write)\b/);
      if (type === 'invoice' || type === 'account') rest = eat(rest, /\b(owe[ds]?|owing|us|to|customers?|clients?|compan(y|ies)|people)\b/);
      if (/_order/.test(type)) rest = eat(rest, /\b(customers?|clients?|compan(y|ies)|who|place[ds]?|placed|received?)\b/);
      if (type === 'invoice') rest = eat(rest, /\b(sent|send|issued?|raised?|received?)\b/);
      if (type === 'product') rest = eat(rest, /\b(stock(ed)?|carry|sell|make|keep|offer)\b/);
      if (type === 'deal' && /\b(signed|sign|won|bought|buy)\b/.test(base)) rest = eat(rest, /\b(customers?|clients?|compan(y|ies)|signed|sign|bought|buy)\b/);
      const { rows: hit, words } = narrow(rows, rest, type);
      if (hit.length < rows.length) sure++;
      if (words.length) continue;
      if (!(wantsList || many || total || average || ranked || (type === 'deal' && /pipeline/.test(base)) || (sure && type !== 'product'))) continue;
      if (!sure && !many && !ranked && !average && !(total && ['deal', 'invoice', 'sales_order', 'purchase_order'].includes(type)) && !(wantsList && (type !== 'product' || /\b(products?|items?|skus?|models?|sell)\b/.test(base)))) continue;
      if (!readable.length) { if (CANT[type]) best ||= { sure: 1, score: 0, text: `I can't see any ${CANT[type]} with your access, so I can't answer that. ${TEAM[type]} can.` }; continue; }
      const score = sure + (ranked ? 1 : 0) + ({ invoice: 0.4, deal: 0.3, email: 0.35, account: 0.2 }[type] || 0);
      if (!best || score > best.score) best = { sure, score, text: write(type, t, hit, { sure, money, readable }) };
    }
    return best?.text ? best : null;
  }

  function write(type, t, rows, { money, readable }) {
    const hold = type === 'invoice' && brain.signalsFor(user).find(s => s.kind === 'Credit hold' && rows.some(r => s.evidence.includes(r.id)));
    const next = hold ? hold.action : '';
    if (!rows.length) return `None. I checked the ${plural(readable.length, t.one)} you can read, and nothing matches.`;
    const label = r => type === 'account' || type === 'supplier' ? r.title : type === 'deal' ? r.title : type === 'product' ? r.id : type === 'email' ? `"${r.title}"` : `${r.id} (${r.title.replace(/^.* (for|to) /, '')})`;
    const asks = re => re.test(base);
    if (most || least || soon || recent) {
      let get = t.amount, unit = usd, word = most ? 'largest' : 'smallest', dir = most ? -1 : 1, use = rows, bySale = null;
      const dated = (soon || recent) && !(asks(/\b(most|biggest|largest|smallest|highest|lowest)\b/) && !asks(/\bmost recent(ly)?\b/));
      if (type === 'account' && (dated || asks(/\b(contact|spoke|talk|quiet|hear|active|longest|touch)/))) { get = r => r.fields.last_activity; unit = d => `last activity ${prettyDate(d)}`; dir = asks(/\b(not|quiet\w*|longest|least|oldest)\b/) ? 1 : -1; word = dir === 1 ? 'one with the longest silence' : 'most recently active'; if (asks(/\brenew/)) { get = r => r.fields.renewal_date; use = rows.filter(get); unit = d => `on ${prettyDate(d)}`; word = 'next to renew'; dir = 1; } }
      else if (type === 'account' && !asks(/\b(plan|service)\b/)) { const orders = list('sales_order'); bySale = r => orders.filter(o => o.companies.includes(r.id)); get = r => sum(bySale(r), o => o.fields.amount); use = rows.filter(r => bySale(r).length); unit = n => `${usd(n)} in sales orders`; word = most ? 'largest customer' : 'smallest customer with an order'; }
      else if (type === 'email' || dated) { get = t.date; use = rows.filter(r => soon && !asks(/\b(first|oldest|earliest)\b/) ? t.date(r) >= asOf && r.fields.status !== 'Shipped' && r.fields.status !== 'Paid' : t.date(r) && !(asks(/\bearliest\b/) && r.fields.status === 'Shipped')); unit = d => `on ${prettyDate(d)}`; dir = recent && !soon ? -1 : 1; word = recent && !soon ? 'latest' : asks(/\bnext\b/) ? 'next' : 'earliest'; }
      else if (type === 'deal' && asks(/\bdiscount/)) { get = r => r.fields.discount_pct; unit = n => `${n}%`; word = most ? 'highest discount' : 'lowest discount'; }
      else if (type === 'product') { if (asks(/\b(expensive|price|cheap\w*|cost|valuable|priciest|dearest)\b/)) { get = r => r.fields.list_price; use = rows.filter(get); word = most ? 'most expensive' : 'cheapest'; } else { unit = n => `${n} in stock`; word = most ? 'one with the most stock' : 'one with the least stock'; } }
      else if (/_order/.test(type) && asks(/\b(pumps?|units?|quantity)\b/)) { get = r => r.fields.qty; unit = n => plural(n, 'unit'); }
      if (!use.length) return `None. I checked the ${plural(readable.length, t.one)} you can read, and nothing matches.`;
      const sorted = [...use].sort((a, b) => (get(a) < get(b) ? -1 : get(a) > get(b) ? 1 : 0) * dir), n = top ? Number(top[1]) || { two: 2, three: 3, four: 4, five: 5 }[top[1]] : 1;
      const from = r => bySale ? cite(r, bySale(r)) : cite(r);
      if (n > 1) return reply(`The top ${Math.min(n, sorted.length)} are ${and(sorted.slice(0, n).map(label))}.`, sorted.slice(0, n).map(r => `${label(r)}: ${unit(get(r))} ${from(r)}`));
      const same = sorted.filter(r => get(r) === get(sorted[0]));
      if (type === 'email') return reply(`The ${word} is from ${line(sorted[0]).replace(/ \[\[/, '. [[')}`, [`"${sorted[0].text.split('\n\n').slice(1).join(' ').replace(/\s+/g, ' ')}" ${cite(sorted[0])}`]);
      return reply(`The ${word} is ${and(same.map(label))}${dated && type !== 'account' ? ', ' : ', '}${/^on /.test(unit(get(sorted[0]))) || /activity/.test(unit(get(sorted[0]))) ? unit(get(sorted[0])) : `at ${unit(get(sorted[0]))}`}. ${same.map(from).join('')}`, sorted.length > 1 ? sorted.filter(r => !same.includes(r)).slice(0, 4).map(r => `${label(r)}: ${unit(get(r))} ${from(r)}`) : type === 'account' ? [] : [line(sorted[0])]);
    }
    const lines = rows.slice(0, 10).map(line), worth = ['account', 'email', 'supplier', 'product'].includes(type) ? 0 : sum(rows, t.amount);
    if (average) { const get = type === 'deal' && asks(/\bdiscount/) ? r => r.fields.discount_pct : type === 'product' ? null : t.amount; if (!get) return ''; const n = sum(rows, get) / rows.length; return reply(`The average is ${/discount/.test(base) ? `${Math.round(n * 10) / 10}%` : usd(Math.round(n))} across ${plural(rows.length, t.one)}.`, lines); }
    if (type === 'email' && rows.length === 1) return reply(`${wrote(rows[0])} ${cite(rows)}`);
    if (type === 'account' && total && asks(/\b(plans?|service)\b/)) return reply(`${plural(rows.length, 'customer')} pay ${usd(sum(rows, t.amount))} a year in total for service plans.`, lines);
    const about = type === 'deal' ? (rows.every(closed) ? 'won deal' : rows.some(closed) ? 'deal' : 'open deal') : type === 'invoice' ? (rows.every(r => r.fields.status === 'Unpaid' && r.fields.due_date < asOf) ? 'overdue invoice' : rows.every(r => r.fields.status === 'Unpaid') ? 'unpaid invoice' : 'invoice') : t.one;
    if (many || (total && money) || rows.length > 3 || (type === 'deal' && /pipeline/.test(base))) return reply(`${plural(rows.length, about)}${worth ? `, worth ${usd(worth)} in total` : ''}${rows.length <= 4 && !worth ? `: ${and(rows.map(label))}` : ''}. ${rows.length > 10 ? 'The first 10 are below.' : ''}`.trim(), lines, next);
    return reply(`${and(rows.map(label))}.${worth && rows.length > 1 ? ` ${plural(rows.length, about)}, worth ${usd(worth)} in total.` : ''}`, lines, next);
  }
}
