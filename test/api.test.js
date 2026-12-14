'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const server = require('../server');

let base;
test.before(async () => { await new Promise(r => server.listen(0, r)); base = 'http://localhost:' + server.address().port; });
test.after(() => server.close());

test('GET /api/dashboard returns totals, services, attention, series', async () => {
  const d = await (await fetch(base + '/api/dashboard?service=search')).json();
  assert.equal(d.services.length, 1);
  assert.equal(d.series.length, 30);
  assert.ok(d.totals.errorRate > 0);
});
test('serves the page and blocks path traversal', async () => {
  assert.equal((await fetch(base + '/')).status, 200);
  assert.notEqual((await fetch(base + '/..%2fserver.js')).status, 200);
});
test('bad dates fall back to the full range instead of erroring', async () => {
  const r = await fetch(base + '/api/dashboard?from=garbage');
  assert.equal(r.status, 200);
});
