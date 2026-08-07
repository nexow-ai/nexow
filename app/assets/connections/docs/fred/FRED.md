# FRED (Federal Reserve Economic Data)

**Keyed** (free) macro time series from the St. Louis Fed — GDP, CPI, unemployment, rates,
thousands more. No candle data of its own — a widget reads it with
`ctx.data.venueGet({ provider: 'fred', path, params })` only; there is no
`ctx.data.history()`/`economy()` binding for this venue.

## Auth

Free key from https://fred.stlouisfed.org/docs/api/api_key.html. Unlike the generic keyless
`ctx.data.http()` proxy, FRED has its **own** server proxy
(`server/api/connections/fred.post.ts`) that attaches the connected key server-side as the
`api_key` query param — do **not** put the key in `params` yourself, and don't pass
`file_type`: the proxy force-sets `file_type=json` on every request (FRED defaults to XML
otherwise).

## Endpoints

Call with `ctx.data.venueGet({ provider: 'fred', path: '/fred/...', params: {...} })` — `path`
must start with `/fred/` (the proxy's allow-list):

```
path: /fred/series            params: { series_id: '<id>' }
      (series metadata: title, units, frequency, seasonal_adjustment, observation range)

path: /fred/series/observations   params: { series_id: '<id>',
      observation_start?: 'YYYY-MM-DD', observation_end?: 'YYYY-MM-DD',
      units?: 'lin'|'chg'|'pch'|'pc1'|'log', frequency?: 'd'|'w'|'m'|'q'|'a' }
      (the actual data points — this is what a chart wants)

path: /fred/series/search     params: { search_text: '<text>' }
      (find a series_id by keyword when you don't already know it)
```

## Response shape

```json
// series/observations:
{ "observation_start": "1776-07-04", "units": "lin", "count": 312,
  "observations": [
    { "realtime_start": "2026-08-07", "realtime_end": "2026-08-07", "date": "2026-04-01", "value": "27360.9" },
    { "realtime_start": "2026-08-07", "realtime_end": "2026-08-07", "date": "2026-07-01", "value": "." }
  ] }
```

- `value` is a **string**, and a not-yet-reported point is the literal string `"."` — parse with
  `Number(value)` and treat `NaN`/`"."` as missing, not zero.
- Rows are ordered **oldest first** by default (`sort_order=asc`).
- Common `series_id`s: `GDP`, `GDPC1`, `CPIAUCSL`, `UNRATE`, `FEDFUNDS`, `DGS10`, `M2SL`.

## Gotchas & limits

- Rate limit: **120 requests/minute** per key.
- A bad/missing key answers with an XML-flavored error body even when `file_type=json` was
  requested — check `status` before parsing `data`.
- Series update on their own release schedule (monthly/quarterly for most) — cache generously
  (`cacheSeconds: 300`+), never poll fast.
