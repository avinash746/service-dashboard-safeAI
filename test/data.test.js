'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { clean, load, summarize, dashboard, filterRows } = require('../lib/data');

const row = (o = {}) => ({ date: '2026-10-01', service: 'a', region: 'r', requests: 1000, errors: 10, p95_ms: 100, cost_usd: 5, ...o });

test('normalizes service name casing/whitespace', () => {
  const { rows, issues } = clean([row({ service: ' A ' })]);
  assert.equal(rows[0].service, 'a');
  assert.ok(issues.find(i => i.type === 'service_name_normalized'));
});

test('drops exact duplicates so totals are not double counted', () => {
  const { rows, issues } = clean([row(), row()]);
  assert.equal(rows.length, 1);
  assert.equal(issues.find(i => i.type === 'duplicate_row').count, 1);
});

test('null p95 stays null and is excluded from the latency average (not treated as 0)', () => {
  const { rows } = clean([row({ p95_ms: null }), row({ date: '2026-10-02', p95_ms: 200 })]);
  assert.equal(rows[0].p95_ms, null);
  assert.equal(summarize(rows).p95, 200);
});

test('negative cost is excluded from totals and flagged', () => {
  const { rows, issues } = clean([row({ cost_usd: -50 }), row({ date: '2026-10-02', cost_usd: 7 })]);
  assert.equal(summarize(rows).cost, 7);
  assert.ok(issues.find(i => i.type === 'invalid_cost'));
});

test('missing service-day is reported, not filled with zeros', () => {
  const { meta, issues } = clean([row(), row({ service: 'b' }), row({ date: '2026-10-02' })]);
  assert.deepEqual(meta.missingByDate['2026-10-02'], ['b']);
  assert.ok(issues.find(i => i.type === 'missing_day'));
});

test('rows with errors > requests are dropped', () => {
  const { rows, issues } = clean([row({ errors: 5000 })]);
  assert.equal(rows.length, 0);
  assert.ok(issues.find(i => i.type === 'invalid_row'));
});

test('mislabeled row is reassigned to the only service missing that day', () => {
  const base = [];
  for (const d of ['2026-10-01', '2026-10-02', '2026-10-03']) {
    base.push(row({ date: d, service: 'small', requests: 1000 }), row({ date: d, service: 'big', requests: 100000 }));
  }
  const raw = base.filter(r => !(r.date === '2026-10-03' && r.service === 'big'));
  raw.push(row({ date: '2026-10-03', service: 'Small', requests: 99000 })); // really "big"
  const { rows, issues } = clean(raw);
  assert.ok(issues.find(i => i.type === 'mislabeled_row'));
  assert.equal(rows.find(r => r.date === '2026-10-03' && r.service === 'big').requests, 99000);
});

test('real file: 240 clean rows, 8 services, search is flagged as getting worse', () => {
  const d = load(path.join(__dirname, '..', 'data', 'service-usage.json'));
  assert.equal(d.rows.length, 240);
  assert.equal(d.meta.services.length, 8);
  assert.equal(d.rows.filter(r => r.date === '2026-10-19').length, 8);
  const out = dashboard(d, {});
  assert.ok(out.attention.some(a => a.service === 'search' && a.kind === 'errors'));
});

test('filters by service, date range and search text', () => {
  const d = load(path.join(__dirname, '..', 'data', 'service-usage.json'));
  assert.equal(filterRows(d.rows, { service: 'search' }).length, 30);
  assert.equal(filterRows(d.rows, { from: '2026-10-01', to: '2026-10-03' }).length, 24);
  assert.ok(filterRows(d.rows, { q: 'eu-west' }).every(r => r.region === 'eu-west-1'));
});

test('previous-period comparison only when it fits inside the data', () => {
  const d = load(path.join(__dirname, '..', 'data', 'service-usage.json'));
  assert.equal(dashboard(d, {}).previous, null);
  assert.ok(dashboard(d, { from: '2026-10-24', to: '2026-10-30' }).previous);
});
