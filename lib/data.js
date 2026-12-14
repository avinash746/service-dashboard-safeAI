'use strict';
const fs = require('fs');

// ---------- date helpers (UTC, so no timezone surprises) ----------
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function isValidDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
function addDays(s, n) {
  const d = new Date(s + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function daysBetween(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}
function dateRange(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

// ---------- cleaning ----------
// Returns { rows, issues, meta }. Never throws on bad rows: every problem is
// either repaired (and reported) or dropped (and reported).
function clean(raw) {
  const issues = {};
  const note = (type, title, action, detail) => {
    (issues[type] ||= { type, title, action, count: 0, details: [] });
    issues[type].count++;
    if (issues[type].details.length < 10) issues[type].details.push(detail);
  };

  const rows = [];
  const seen = new Map();
  const conflicts = [];

  raw.forEach((r, i) => {
    if (!r || typeof r !== 'object') {
      return note('invalid_row', 'Unusable rows', 'Dropped', `row ${i}: not an object`);
    }
    const service = String(r.service ?? '').trim().toLowerCase();
    if (r.service !== service && service) {
      note('service_name_normalized', 'Inconsistent service names',
        'Trimmed + lower-cased so it counts under the right service',
        `"${r.service}" -> "${service}" (${r.date})`);
    }
    if (!service || !isValidDate(r.date)) {
      return note('invalid_row', 'Unusable rows', 'Dropped', `row ${i}: bad date/service`);
    }
    const requests = Number(r.requests), errors = Number(r.errors);
    if (!Number.isFinite(requests) || !Number.isFinite(errors) || requests < 0 || errors < 0 || errors > requests) {
      return note('invalid_row', 'Unusable rows', 'Dropped', `${r.date} ${service}: requests=${r.requests} errors=${r.errors}`);
    }

    let p95 = r.p95_ms;
    if (p95 === null || p95 === undefined || !Number.isFinite(Number(p95)) || Number(p95) <= 0) {
      note('missing_p95', 'Missing latency (p95)',
        'Kept the row for requests/errors/cost; excluded from latency averages (not treated as 0)',
        `${r.date} ${service}`);
      p95 = null;
    } else p95 = Number(p95);

    let cost = r.cost_usd;
    if (cost === null || cost === undefined || !Number.isFinite(Number(cost)) || Number(cost) < 0) {
      note('invalid_cost', 'Negative / invalid cost',
        'Kept the row but excluded the cost from totals (looks like a refund/credit or billing glitch); flagged on the chart',
        `${r.date} ${service}: cost_usd=${r.cost_usd}`);
      cost = null;
    } else cost = Number(cost);

    const row = { date: r.date, service, region: String(r.region ?? 'unknown'), requests, errors, p95_ms: p95, cost_usd: cost };

    const key = row.date + '|' + row.service;
    if (seen.has(key)) {
      const prev = seen.get(key);
      const same = ['requests', 'errors', 'p95_ms', 'cost_usd', 'region'].every(k => prev[k] === row[k]);
      if (same) {
        note('duplicate_row', 'Exact duplicate rows',
          'Dropped the repeat so requests/cost are not double counted', `${row.date} ${row.service}`);
      } else {
        conflicts.push(row); // resolved below, once we know which services are missing that day
      }
      return;
    }
    seen.set(key, row);
    rows.push(row);
  });

  rows.sort((a, b) => a.date.localeCompare(b.date) || a.service.localeCompare(b.service));

  const services = [...new Set(rows.map(r => r.service))].sort();
  const median = svc => {
    const v = rows.filter(r => r.service === svc).map(r => r.requests).sort((a, b) => a - b);
    return v.length ? v[Math.floor(v.length / 2)] : null;
  };

  // A second row for an existing (date, service) with different numbers. If exactly one
  // service has no row that day AND this row's traffic looks like that service (and not
  // like the one it claims to be), treat it as a mislabeled row and reassign it.
  // Otherwise keep the first row and drop this one.
  const haveKeys = new Set(rows.map(r => r.date + '|' + r.service));
  for (const row of conflicts) {
    const missing = services.filter(s => !haveKeys.has(row.date + '|' + s));
    const cand = missing.length === 1 ? missing[0] : null;
    const dist = svc => Math.abs(Math.log(row.requests / (median(svc) || row.requests)));
    if (cand && dist(cand) < 0.5 && dist(row.service) > 1.5) {
      note('mislabeled_row', 'Row filed under the wrong service',
        `Reassigned to "${cand}": that service had no row this day and the traffic (${row.requests.toLocaleString('en-US')} requests) matches it, not "${row.service}"`,
        `${row.date}: second "${row.service}" row -> ${cand}`);
      rows.push({ ...row, service: cand });
      haveKeys.add(row.date + '|' + cand);
    } else {
      note('conflicting_duplicate', 'Conflicting duplicate rows',
        'Kept the first row, dropped the later one', `${row.date} ${row.service}`);
    }
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.service.localeCompare(b.service));

  // Missing service-days (gaps are reported, never invented).
  const minDate = rows.length ? rows[0].date : null;
  const maxDate = rows.length ? rows[rows.length - 1].date : null;
  const have = new Set(rows.map(r => r.date + '|' + r.service));
  const missingByDate = {};
  if (minDate) {
    for (const d of dateRange(minDate, maxDate)) {
      for (const s of services) {
        if (!have.has(d + '|' + s)) {
          (missingByDate[d] ||= []).push(s);
          note('missing_day', 'Missing service-days',
            'Left as a gap (not filled with zeros); the chart marks that day as incomplete', `${d} ${s}`);
        }
      }
    }
  }
  for (const r of rows) {
    if (r.cost_usd === null) (missingByDate[r.date] ||= []).push(r.service + ' (cost)');
  }

  return {
    rows,
    issues: Object.values(issues),
    meta: { services, minDate, maxDate, regions: [...new Set(rows.map(r => r.region))].sort(), missingByDate },
  };
}

function load(file) {
  return clean(JSON.parse(fs.readFileSync(file, 'utf8')));
}

// ---------- aggregation ----------
function summarize(rows) {
  let requests = 0, errors = 0, cost = 0, costDays = 0, p95w = 0, p95req = 0, p95max = null;
  for (const r of rows) {
    requests += r.requests;
    errors += r.errors;
    if (r.cost_usd !== null) { cost += r.cost_usd; costDays++; }
    if (r.p95_ms !== null) {
      p95w += r.p95_ms * r.requests; p95req += r.requests;
      p95max = p95max === null ? r.p95_ms : Math.max(p95max, r.p95_ms);
    }
  }
  return {
    requests, errors,
    errorRate: requests ? errors / requests : null,
    // request-weighted average of daily p95 values (an approximation: true p95 can't be rebuilt from daily p95s)
    p95: p95req ? p95w / p95req : null,
    p95Max: p95max,
    cost: round(cost, 2),
    costDays,
    avgDailyCost: costDays ? cost / costDays : null,
    days: new Set(rows.map(r => r.date)).size,
  };
}
const round = (n, d) => Math.round(n * 10 ** d) / 10 ** d;

function filterRows(rows, { service, from, to, q } = {}) {
  const set = service && service !== 'all' ? new Set(String(service).toLowerCase().split(',')) : null;
  const needle = q ? String(q).trim().toLowerCase() : '';
  return rows.filter(r =>
    (!set || set.has(r.service)) &&
    (!from || r.date >= from) &&
    (!to || r.date <= to) &&
    (!needle || r.service.includes(needle) || r.region.toLowerCase().includes(needle)));
}

// Compare last 7 days of the dataset to the 7 before that.
function weekOverWeek(serviceRows, endDate) {
  const last = serviceRows.filter(r => r.date > addDays(endDate, -7) && r.date <= endDate);
  const prev = serviceRows.filter(r => r.date > addDays(endDate, -14) && r.date <= addDays(endDate, -7));
  const a = summarize(last), b = summarize(prev);
  return { last: a, prev: b };
}

const ratio = (a, b) => (a !== null && b ? a / b : null);

function attentionFor(service, wow) {
  const out = [];
  const { last, prev } = wow;
  if (last.errorRate !== null && prev.errorRate) {
    const x = last.errorRate / prev.errorRate;
    if (x >= 1.5 && last.errorRate - prev.errorRate >= 0.001) {
      out.push({
        service, kind: 'errors', severity: x >= 2 ? 'high' : 'medium',
        title: `${service}: error rate is climbing`,
        detail: `${pct(last.errorRate)} over the last 7 days vs ${pct(prev.errorRate)} the 7 days before (${x.toFixed(1)}x).`,
        score: x,
      });
    }
  }
  const lx = ratio(last.p95, prev.p95);
  if (lx !== null && lx >= 1.25 && last.p95 - prev.p95 >= 20) {
    out.push({
      service, kind: 'latency', severity: lx >= 1.5 ? 'high' : 'medium',
      title: `${service}: p95 latency is slower`,
      detail: `${Math.round(last.p95)} ms vs ${Math.round(prev.p95)} ms the week before (+${Math.round((lx - 1) * 100)}%).`,
      score: lx,
    });
  }
  const cx = ratio(last.avgDailyCost, prev.avgDailyCost);
  if (cx !== null && cx >= 1.2 && last.avgDailyCost - prev.avgDailyCost >= 2) {
    out.push({
      service, kind: 'cost', severity: 'medium',
      title: `${service}: spend is up`,
      detail: `$${last.avgDailyCost.toFixed(0)}/day vs $${prev.avgDailyCost.toFixed(0)}/day the week before (+${Math.round((cx - 1) * 100)}%).`,
      score: cx,
    });
  }
  return out;
}
const pct = n => (n * 100).toFixed(n < 0.1 ? 2 : 1) + '%';

function dailySeries(rows, missingByDate) {
  const by = new Map();
  for (const r of rows) (by.get(r.date) || by.set(r.date, []).get(r.date)).push(r);
  return [...by.keys()].sort().map(date => {
    const s = summarize(by.get(date));
    return {
      date, requests: s.requests, errorRate: s.errorRate, p95: s.p95, cost: s.cost,
      incomplete: (missingByDate[date] || []).length > 0 ? missingByDate[date] : null,
    };
  });
}

// Everything the page needs, in one call.
function dashboard(data, query = {}) {
  const { rows, meta } = data;
  const filters = { service: query.service || 'all', q: query.q || '' };
  const from = isValidDate(query.from) ? query.from : meta.minDate;
  const to = isValidDate(query.to) ? query.to : meta.maxDate;

  const current = filterRows(rows, { ...filters, from, to });
  const totals = summarize(current);

  // previous window of equal length, only if it fits inside the data we have
  let previous = null;
  if (from && to && from <= to) {
    const len = daysBetween(from, to) + 1;
    const pFrom = addDays(from, -len), pTo = addDays(from, -1);
    if (pFrom >= meta.minDate) previous = { from: pFrom, to: pTo, ...summarize(filterRows(rows, { ...filters, from: pFrom, to: pTo })) };
  }

  const visible = [...new Set(filterRows(rows, filters).map(r => r.service))].sort();
  const services = visible.map(s => {
    const mine = current.filter(r => r.service === s);
    const wow = weekOverWeek(rows.filter(r => r.service === s), meta.maxDate);
    const flags = attentionFor(s, wow);
    return {
      service: s,
      region: mine[0]?.region || rows.find(r => r.service === s)?.region,
      ...summarize(mine),
      wow: { errorRateLast7: wow.last.errorRate, errorRatePrev7: wow.prev.errorRate, p95Last7: wow.last.p95, p95Prev7: wow.prev.p95 },
      flags: flags.map(f => f.kind),
    };
  });

  const attention = visible
    .flatMap(s => attentionFor(s, weekOverWeek(rows.filter(r => r.service === s), meta.maxDate)))
    .sort((a, b) => (b.severity === 'high') - (a.severity === 'high') || b.score - a.score);

  return {
    range: { from, to, min: meta.minDate, max: meta.maxDate },
    totals, previous, services, attention,
    series: dailySeries(current, meta.missingByDate),
  };
}

module.exports = { clean, load, summarize, filterRows, dashboard, weekOverWeek, attentionFor, dailySeries, addDays, isValidDate };
