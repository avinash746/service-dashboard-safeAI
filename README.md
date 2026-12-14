# Service morning check

A one-page dashboard for an operations lead with ~10 minutes each morning.
Input: 30 days of usage for 8 services (`data/service-usage.json`).

## Run it

```bash
npm start        # http://localhost:3000   (PORT=4000 npm start to change the port)
npm test         # 13 tests
```

Needs Node 18+. **No dependencies, no install step**, no build.

## What the page shows (top to bottom)

1. **Needs a look**: services that got worse in the last 7 days vs the 7 days before
   (error rate >= 1.5x, p95 >= 1.25x, or daily spend >= 1.2x). Click a card to focus on that service.
   With this data it surfaces `search`: error rate 0.84% -> 2.70%, p95 336 ms -> 1,105 ms.
2. **Three numbers**: error rate, p95 latency, spend, each compared to the previous period of equal length.
3. **Daily trend** chart (error rate / p95 / spend).
4. **Services table**: sortable; click a row to filter.
5. **Filters**: service, date range, text search (service or region).
6. **Data notes** button: every cleaning step, so nothing is changed silently.

## API

| Endpoint | What |
|---|---|
| `GET /api/dashboard?service=&from=&to=&q=` | totals, previous period, per-service rows, attention list, daily series |
| `GET /api/meta` | services, regions, date range (fills the filters) |
| `GET /api/data-quality` | list of data problems found and what was done |

## Rough edges in the data and what I did

| Problem | Handling |
|---|---|
| `Payments-API` (different casing) | names are trimmed + lower-cased |
| That row (2026-10-19) is a second `payments-api` row with ~588k requests, while payments normally has ~90k, and `web-gateway` has no row that day | looks like web-gateway filed under the wrong name. Reassigned **only** because exactly one service was missing, and the traffic matches it and not payments. Reported in Data notes. If the rule doesn't hold, the row is dropped instead. |
| Exact duplicate row (payments-api, 2026-10-12) | dropped, so it isn't double counted |
| `p95_ms: null` (2 rows) | row kept for requests/errors/cost; excluded from latency average (not turned into 0) |
| Negative `cost_usd` (search, 2026-10-09, -130.28) | excluded from spend totals, not "fixed" with abs(); the day is marked incomplete on the spend chart |
| Missing days | never filled with zeros; chart marks incomplete days |

## Decisions and limits

- Overall p95 is a **request-weighted average of daily p95s**. A true p95 can't be rebuilt from daily p95s. Labeled "avg", with the worst day shown.
- Error rate is `sum(errors) / sum(requests)` (weighted), not an average of daily percentages.
- Cleaning happens once at startup. Raw data is never mutated.
- Charts are hand-written SVG to keep it dependency-free.

## One thing I'd change

The alert thresholds (1.5x errors, 1.25x latency, 1.2x spend) are guesses. With more history I'd compare each service to its own normal range (e.g. mean +/- 3 sigma) so noisy services like `reports` don't cry wolf and stable ones get caught earlier. Second: confirm the "mislabeled row" call with whoever owns the data pipeline instead of inferring it.

## Where I stopped

Core + all three stretches (date range + search, self-flagging, tests). Not done: persistent filters in the URL, mobile polish of the table, browser-level tests.
