'use strict';
const $ = s => document.querySelector(s);
const state = { metric: 'errorRate', sort: { k: 'errorRate', dir: -1 }, data: null };
const NS = 'http://www.w3.org/2000/svg';

// ---------- formatting ----------
const fmt = {
  pct: n => n == null ? '–' : (n * 100).toFixed(n < 0.1 ? 2 : 1) + '%',
  ms: n => n == null ? '–' : Math.round(n).toLocaleString('en-US') + ' ms',
  usd: n => n == null ? '–' : '$' + Math.round(n).toLocaleString('en-US'),
  num: n => n == null ? '–' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n),
};
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v);
  }
  for (const k of kids) e.append(k);
  return e; // text is always appended as text nodes, never parsed as HTML
}

// ---------- data ----------
function query() {
  const p = new URLSearchParams();
  const v = { service: $('#f-service').value, from: $('#f-from').value, to: $('#f-to').value, q: $('#f-q').value.trim() };
  for (const [k, x] of Object.entries(v)) if (x && x !== 'all') p.set(k, x);
  return p.toString();
}
let reqId = 0;
async function refresh() {
  const id = ++reqId;
  try {
    const r = await fetch('/api/dashboard?' + query());
    if (!r.ok) throw new Error('Server returned ' + r.status);
    const d = await r.json();
    if (id !== reqId) return; // a newer request superseded this one
    $('#error').hidden = true;
    state.data = d;
    render();
  } catch (e) {
    $('#error').hidden = false;
    $('#error').textContent = 'Could not load data: ' + e.message;
  }
}

// ---------- render ----------
function render() {
  const d = state.data;
  $('#subtitle').textContent = `${d.range.from} → ${d.range.to} · ${d.totals.days} days · ${d.services.length} service${d.services.length === 1 ? '' : 's'}`;
  renderAttention(d); renderKpis(d); renderChart(d); renderTable(d);
}

function renderAttention(d) {
  const box = $('#attention'); box.replaceChildren();
  if (!d.attention.length) {
    box.append(el('div', { class: 'card ok' }, el('b', {}, 'Nothing unusual'), el('span', {}, 'No service got noticeably worse week over week.')));
    return;
  }
  for (const a of d.attention) {
    box.append(el('div', { class: 'card ' + a.severity, tabindex: '0', role: 'button',
      onclick: () => { $('#f-service').value = a.service; refresh(); } },
      el('b', {}, a.title), el('span', {}, a.detail)));
  }
}

function delta(cur, prev, { invertGood = true, kind }) {
  if (prev == null || cur == null || prev === 0) return el('div', { class: 'd' }, 'no earlier period to compare');
  const ch = (cur - prev) / prev;
  const up = ch > 0.02, down = ch < -0.02;
  const txt = `${ch > 0 ? '▲' : ch < 0 ? '▼' : '='} ${Math.abs(ch * 100).toFixed(0)}% vs previous ${kind}`;
  return el('div', { class: 'd ' + (up ? 'up' : down ? 'down' : '') }, txt);
}

function renderKpis(d) {
  const t = d.totals, p = d.previous, box = $('#kpis'); box.replaceChildren();
  const days = `${t.days}-day period`;
  const mk = (label, val, dl, sub) => el('div', { class: 'kpi' }, el('div', { class: 'l' }, label), el('div', { class: 'v' }, val), dl, el('div', { class: 'd' }, sub));
  box.append(
    mk('Error rate', fmt.pct(t.errorRate), delta(t.errorRate, p?.errorRate, { kind: 'period' }), `${t.errors.toLocaleString('en-US')} of ${fmt.num(t.requests)} requests`),
    mk('p95 latency (avg)', fmt.ms(t.p95), delta(t.p95, p?.p95, { kind: 'period' }), `worst day: ${fmt.ms(t.p95Max)}`),
    mk('Spend', fmt.usd(t.cost), delta(t.avgDailyCost, p?.avgDailyCost, { kind: 'period' }),
      t.costDays < t.days * Math.max(1, d.services.length) ? `${days}; some days lack cost data (see Data notes)` : days),
  );
}

// line chart, hand-rolled SVG so there are no dependencies
function renderChart(d) {
  const m = state.metric, box = $('#chart'); box.replaceChildren();
  const labels = { errorRate: 'Error rate per day', p95: 'p95 latency per day (request-weighted avg)', cost: 'Spend per day' };
  $('#chart-title').textContent = labels[m];
  const pts = d.series.filter(s => s[m] != null);
  if (pts.length < 1) { box.append(el('div', { class: 'empty' }, 'No data for these filters.')); return; }
  const W = 900, H = 260, L = 56, R = 16, T = 14, B = 30;
  const vals = pts.map(p => p[m]);
  const max = Math.max(...vals) * 1.1 || 1, min = m === 'errorRate' ? 0 : 0;
  const x = i => L + (pts.length === 1 ? (W - L - R) / 2 : i * (W - L - R) / (pts.length - 1));
  const y = v => T + (1 - (v - min) / (max - min)) * (H - T - B);
  const f = m === 'errorRate' ? fmt.pct : m === 'p95' ? fmt.ms : fmt.usd;
  const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const add = (tag, attrs, parent = svg) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); parent.append(e); return e; };
  for (let i = 0; i <= 4; i++) {
    const v = min + (max - min) * i / 4, yy = y(v);
    add('line', { x1: L, x2: W - R, y1: yy, y2: yy, stroke: 'currentColor', 'stroke-opacity': .12 });
    add('text', { x: L - 8, y: yy + 4, 'text-anchor': 'end', 'font-size': 11, fill: 'currentColor', 'fill-opacity': .6 }).textContent = f(v);
  }
  const step = Math.ceil(pts.length / 8);
  pts.forEach((p, i) => { if (i % step === 0) add('text', { x: x(i), y: H - 8, 'text-anchor': 'middle', 'font-size': 11, fill: 'currentColor', 'fill-opacity': .6 }).textContent = p.date.slice(5); });
  add('polyline', { points: pts.map((p, i) => `${x(i)},${y(p[m])}`).join(' '), fill: 'none', stroke: '#0b8f67', 'stroke-width': 2.2, 'stroke-linejoin': 'round' });
  const tip = $('#tip');
  pts.forEach((p, i) => {
    const bad = m === 'cost' && p.incomplete; // cost totals are understated on incomplete days
    add('circle', { cx: x(i), cy: y(p[m]), r: bad ? 5 : 3, fill: bad ? 'transparent' : '#0b8f67', stroke: bad ? '#b45309' : 'none', 'stroke-width': 2 });
    const hit = add('rect', { x: x(i) - (W - L - R) / pts.length / 2, y: T, width: (W - L - R) / pts.length, height: H - T - B, fill: 'transparent' });
    hit.addEventListener('mousemove', e => {
      tip.hidden = false; tip.style.left = e.clientX + 12 + 'px'; tip.style.top = e.clientY + 12 + 'px';
      tip.textContent = `${p.date}\n${f(p[m])}` + (p.incomplete && m === 'cost' ? `\nincomplete: ${p.incomplete.join(', ')}` : '');
    });
    hit.addEventListener('mouseleave', () => { tip.hidden = true; });
  });
  box.append(svg);
  const gaps = d.series.filter(s => s.incomplete).length;
  $('#chart-note').textContent = m === 'cost' && gaps ? `Hollow orange points are days where a service's cost is missing, so that day's total is too low.` : '';
}

function trendOf(s) { const a = s.wow.errorRateLast7, b = s.wow.errorRatePrev7; return a != null && b ? a / b : null; }
const sortVal = (s, k) => k === 'trend' ? trendOf(s) : s[k];

function renderTable(d) {
  const tb = $('#tbl tbody'); tb.replaceChildren();
  const { k, dir } = state.sort;
  const rows = [...d.services].sort((a, b) => {
    const x = sortVal(a, k), y = sortVal(b, k);
    if (x == null) return 1; if (y == null) return -1;
    return (typeof x === 'string' ? x.localeCompare(y) : x - y) * dir;
  });
  document.querySelectorAll('#tbl th').forEach(th => { th.classList.toggle('sorted', th.dataset.k === k); th.classList.toggle('asc', th.dataset.k === k && dir === 1); });
  if (!rows.length) { tb.append(el('tr', {}, el('td', { colspan: 7, class: 'empty' }, 'No services match these filters.'))); return; }
  for (const s of rows) {
    const t = trendOf(s);
    const name = el('td', {}, s.service);
    if (s.flags.length) name.append(el('span', { class: 'pill' + (s.flags.includes('errors') ? ' high' : '') }, s.flags.join(' · ')));
    const tr = el('tr', { onclick: () => { $('#f-service').value = s.service; refresh(); } },
      name, el('td', {}, s.region || '–'),
      el('td', { class: 'num' }, fmt.num(s.requests)),
      el('td', { class: 'num' }, fmt.pct(s.errorRate)),
      el('td', { class: 'num' }, t == null ? '–' : `${fmt.pct(s.wow.errorRatePrev7)} → ${fmt.pct(s.wow.errorRateLast7)}`),
      el('td', { class: 'num' }, fmt.ms(s.p95)),
      el('td', { class: 'num' }, fmt.usd(s.cost)));
    tb.append(tr);
  }
}

// ---------- data notes ----------
async function loadNotes() {
  const r = await fetch('/api/data-quality'); const q = await r.json();
  $('#dq-count').textContent = q.issues.reduce((n, i) => n + i.count, 0);
  const p = $('#dq-panel'); p.replaceChildren(el('p', {}, `${q.rows} usable rows after cleaning. Nothing was silently changed: every fix is listed here.`));
  for (const i of q.issues) {
    p.append(el('h3', {}, `${i.title} (${i.count})`), el('p', {}, 'What we did: ' + i.action));
    p.append(el('ul', {}, ...i.details.map(x => el('li', {}, x))));
  }
}

// ---------- wiring ----------
async function init() {
  const meta = await (await fetch('/api/meta')).json();
  for (const s of meta.services) $('#f-service').append(el('option', { value: s }, s));
  for (const id of ['#f-from', '#f-to']) { $(id).min = meta.minDate; $(id).max = meta.maxDate; }
  $('#f-service').addEventListener('change', refresh);
  $('#f-from').addEventListener('change', refresh);
  $('#f-to').addEventListener('change', refresh);
  let t; $('#f-q').addEventListener('input', () => { clearTimeout(t); t = setTimeout(refresh, 200); });
  $('#f-reset').addEventListener('click', () => { $('#f-service').value = 'all'; $('#f-from').value = ''; $('#f-to').value = ''; $('#f-q').value = ''; refresh(); });
  $('#metric-tabs').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    state.metric = b.dataset.m;
    document.querySelectorAll('#metric-tabs button').forEach(x => x.setAttribute('aria-selected', x === b));
    renderChart(state.data);
  });
  document.querySelectorAll('#tbl th').forEach(th => th.addEventListener('click', () => {
    const k = th.dataset.k; state.sort = { k, dir: state.sort.k === k ? -state.sort.dir : (k === 'service' || k === 'region' ? 1 : -1) }; renderTable(state.data);
  }));
  $('#dq-btn').addEventListener('click', () => { const p = $('#dq-panel'); p.hidden = !p.hidden; $('#dq-btn').setAttribute('aria-expanded', !p.hidden); });
  await Promise.all([refresh(), loadNotes()]);
}
init().catch(e => { $('#error').hidden = false; $('#error').textContent = 'Failed to start: ' + e.message; });
