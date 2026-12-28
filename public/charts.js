// Small charts drawn as SVG at the size they are shown. Each one takes plain rows and an onpick(id) for opening a record.
const NS = 'http://www.w3.org/2000/svg';
export function s(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== false) k.startsWith('on') ? el.addEventListener(k.slice(2), v) : el.setAttribute(k, v);
  el.append(...kids.flat(9).filter(k => k !== null && k !== undefined && k !== false));
  return el;
}
export const short = n => '$' + (n >= 1e6 ? (n / 1e6).toFixed(2).replace(/\.?0+$/, '') + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K' : Math.round(n));

const tip = document.createElement('div');
tip.className = 'tip'; tip.hidden = true; tip.setAttribute('role', 'presentation');
document.body.append(tip);
// Shows `lines` beside the pointer, or beside the mark when it has keyboard focus.
export function hint(el, lines) {
  const show = (x, y) => {
    tip.replaceChildren(...lines.map((l, i) => { const p = document.createElement(i ? 'div' : 'b'); p.textContent = l; return p; }));
    tip.hidden = false;
    const w = tip.offsetWidth, t = tip.offsetHeight;
    tip.style.left = Math.max(8, Math.min(innerWidth - w - 8, x - w / 2)) + 'px';
    tip.style.top = (y - t - 14 < 8 ? y + 18 : y - t - 14) + 'px';
  };
  el.addEventListener('pointermove', e => show(e.clientX, e.clientY));
  el.addEventListener('pointerleave', () => { tip.hidden = true; });
  el.addEventListener('focus', () => { const b = el.getBoundingClientRect(); show(b.x + b.width / 2, b.y); });
  el.addEventListener('blur', () => { tip.hidden = true; });
  return el;
}
export const clearHint = () => { tip.hidden = true; };

const watch = new ResizeObserver(list => { for (const { target } of list) if (target.redraw && target.clientWidth !== target.drawn) { target.drawn = target.clientWidth; target.redraw(target.clientWidth); } });
function responsive(label, draw) {
  const box = document.createElement('div');
  box.className = 'chart'; box.setAttribute('role', 'group'); box.setAttribute('aria-label', label);
  box.redraw = w => { if (w) box.replaceChildren(draw(w)); };
  watch.observe(box);
  return box;
}
const pickable = (onclick, name) => ({ class: 'pick', tabindex: 0, role: 'button', 'aria-label': name, onclick, onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onclick(); } } });

const utc = d => Date.UTC(...d.split('-').map((n, i) => i === 1 ? n - 1 : +n));
const DAY = 864e5, MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dm = d => `${+d.slice(8, 10)} ${MONTHS[+d.slice(5, 7) - 1]}`;

// One row per order: the date the customer was told, the date the ERP plans, and the date it can really ship.
export function deliveries(rows, today, onpick) {
  return responsive('Delivery dates by order', w => {
    const all = rows.flatMap(r => [r.told, r.plan, r.real]).filter(Boolean).concat(today).map(utc), from = Math.min(...all) - 4 * DAY, to = Math.max(...all) + 6 * DAY;
    const row = 62, top = 30, H = top + rows.length * row, x = d => 10 + (utc(d) - from) / (to - from) * (w - 20);
    const ticks = [];
    for (let t = new Date(from); t <= to; t = new Date(t.getTime() + DAY)) if (t.getUTCDate() === 1 || (t.getUTCDate() === 15 && w > 480)) ticks.push(t.toISOString().slice(0, 10));
    return s('svg', { width: w, height: H, viewBox: `0 0 ${w} ${H}` },
      ticks.map(t => [s('line', { x1: x(t), x2: x(t), y1: 22, y2: H, class: 'grid' }), Math.abs(x(t) - x(today)) > 52 && s('text', { x: x(t), y: 13, 'text-anchor': 'middle', class: 'axis' }, dm(t))]),
      s('line', { x1: x(today), x2: x(today), y1: 22, y2: H, class: 'ref' }), s('text', { x: x(today), y: 13, 'text-anchor': 'middle', class: 'axis strong' }, 'Today'),
      rows.map((r, i) => {
        const y = top + i * row + 42, told = r.told || r.plan, end = [r.plan, r.real].filter(Boolean).sort().at(-1), late = end && end > told, days = late ? Math.round((utc(end) - utc(told)) / DAY) : 0;
        const status = !r.plan ? 'Not planned' : late ? `${days} days late` : 'On plan';
        const g = s('g', pickable(() => onpick(r.id), `${r.company}, ${status}`),
          s('rect', { x: 0, y: y - 38, width: w, height: row - 4, class: 'hit' }),
          s('text', { x: 10, y: y - 20, class: 'label' }, r.company), s('text', { x: w - 10, y: y - 20, 'text-anchor': 'end', class: 'label ' + (late || !r.plan ? 'bad' : '') }, (late || !r.plan ? '▲ ' : '') + status),
          s('line', { x1: 10, x2: w - 10, y1: y, y2: y, class: 'track' }),
          late && s('line', { x1: x(told), x2: x(end), y1: y, y2: y, class: 'late' }),
          r.told && s('circle', { cx: x(r.told), cy: y, r: 7, class: 'told' }),
          r.plan && s('circle', { cx: x(r.plan), cy: y, r: r.told === r.plan ? 3 : 5.5, class: 'plan' }),
          r.real && s('path', { d: `M${x(r.real)} ${y - 8}l8 8-8 8-8-8z`, class: 'real' }));
        return hint(g, [`${r.company}, ${r.what}`, ...[r.told && `Customer was told ${dm(r.told)}`, r.plan ? `ERP plans ${dm(r.plan)}` : 'Nothing planned in the ERP', r.real && `Can really ship ${dm(r.real)}`].filter(Boolean)]);
      }));
  });
}

const nice = max => { const p = 10 ** Math.floor(Math.log10(max / 4 || 1)); return [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 10].map(m => m * p).find(v => v * 4 >= max) || p * 10; };
// Two stacked series per month.
export function months(rows, names) {
  return responsive('Deal value by closing month', w => {
    const H = 232, top = 22, base = H - 28, left = 46, step = nice(Math.max(...rows.map(r => r.won + r.open))), high = step * 4, y = v => base - v / high * (base - top), slot = (w - left) / rows.length, bar = Math.min(24, slot * .5);
    const column = (x, v0, v1, cls, cap) => { if (v1 <= v0) return null; const t = y(v1), b = y(v0) - (v0 ? 2 : 0), r = cap ? 4 : 0; return s('path', { d: `M${x} ${b}V${t + r}q0 ${-r} ${r} ${-r}h${bar - 2 * r}q${r} 0 ${r} ${r}V${b}z`, class: cls }); };
    return s('svg', { width: w, height: H, viewBox: `0 0 ${w} ${H}` },
      [0, 1, 2, 3, 4].map(i => [s('line', { x1: left, x2: w, y1: y(i * step), y2: y(i * step), class: 'grid' }), s('text', { x: left - 8, y: y(i * step) + 4, 'text-anchor': 'end', class: 'axis' }, i ? short(i * step) : '0')]),
      rows.map((r, i) => {
        const x = left + slot * (i + .5) - bar / 2, total = r.won + r.open, label = MONTHS[+r.month.slice(5) - 1];
        return hint(s('g', { tabindex: 0, class: 'pick', role: 'img', 'aria-label': `${label}: ${names[0]} ${short(r.won)}, ${names[1]} ${short(r.open)}` },
          s('rect', { x: left + slot * i, y: top - 18, width: slot, height: base - top + 18, class: 'hit' }), column(x, 0, r.won, 'won', !r.open), column(x, r.won, total, 'open', true),
          total > 0 && s('text', { x: x + bar / 2, y: y(total) - 7, 'text-anchor': 'middle', class: 'label' }, short(total)), s('text', { x: x + bar / 2, y: H - 8, 'text-anchor': 'middle', class: 'axis' }, label)),
        [`${label} ${r.month.slice(0, 4)}`, `${names[0]}: ${short(r.won)}`, `${names[1]}: ${short(r.open)}`]);
      }));
  });
}

// Every record is a dot on its system's line. The lines meet at the number of open issues.
export function flow(systems, open, onpick, word = open === 1 ? 'issue' : 'issues') {
  return responsive(`${Object.values(systems).reduce((n, x) => n + x.rows.length, 0)} records in ${Object.keys(systems).length} systems lead to ${open} ${word}`, w => {
    const H = 300, node = w < 480 ? 40 : 54, cx = w - node - 4, cy = H / 2, keys = Object.keys(systems), gap = H / keys.length;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    return s('svg', { width: w, height: H, viewBox: `0 0 ${w} ${H}`, class: 'flow' },
      keys.map((k, i) => {
        const y = gap * (i + .5) + 9, bend = cx - node - Math.min(110, w * .2), d = `M0 ${y}H${bend}C${bend + (cx - bend) * .6} ${y} ${cx - (cx - bend) * .45} ${cy} ${cx} ${cy}`, rows = systems[k].rows, room = bend - 14;
        return [s('path', { d, class: 'line ' + k }), !still && s('circle', { r: 4, class: 'spark' }, s('animateMotion', { path: d, dur: `${5 + i}s`, begin: `${-i * 1.7}s`, repeatCount: 'indefinite' })),
          s('text', { x: 0, y: y - 21 }, systems[k].label, s('tspan', { dx: 10, class: 'n' }, `${rows.length} record${rows.length === 1 ? '' : 's'}`)),
          rows.map((r, j) => hint(s('circle', { cx: 8 + (rows.length > 1 ? j / (rows.length - 1) : 0) * room, cy: y, r: r.issue ? (w < 480 ? 4.5 : 6) : w < 480 ? 1.6 : 3.5, class: `dot ${k}${r.issue ? ' issue' : ''}`, onclick: () => onpick(r.id) }), [r.title, r.issue ? `${r.id}, part of an open issue` : r.id]))];
      }),
      s('circle', { cx, cy, r: node, class: 'node' }), s('text', { x: cx, y: cy + (node > 50 ? 8 : 6), 'text-anchor': 'middle', class: 'big', 'font-size': node * .82 }, open), s('text', { x: cx, y: cy + node * .52, 'text-anchor': 'middle', class: 'small' }, word));
  });
}
