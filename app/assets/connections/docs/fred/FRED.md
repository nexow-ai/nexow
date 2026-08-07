# FRED (Federal Reserve Economic Data)

**Keyed** (free) macro time series from the St. Louis Fed — GDP, CPI, unemployment, rates,
thousands more. An **OPEN-DATA** venue: a widget reads it with `ctx.data.http({ url })` only —
there is no `ctx.data.history()`/`economy()` binding for this venue.

## Auth

Free key from https://fred.stlouisfed.org/docs/api/api_key.html. `ctx.data.http()` attaches
**no** stored credential automatically (the shared proxy only forwards Accept/Accept-Language/
User-Agent headers) — put `api_key=<the user's key>` directly in the URL query string yourself.

## Endpoints

```
GET https://api.stlouisfed.org/fred/series?series_id=<id>&api_key=<key>&file_type=json
      (series metadata: title, units, frequency, seasonal_adjustment, observation range)

GET https://api.stlouisfed.org/fred/series/observations?series_id=<id>&api_key=<key>&file_type=json
      [&observation_start=YYYY-MM-DD&observation_end=YYYY-MM-DD]
      [&units=lin|chg|pch|pc1|log&frequency=d|w|m|q|a]
      (the actual data points — this is what a chart wants)

GET https://api.stlouisfed.org/fred/series/search?search_text=<text>&api_key=<key>&file_type=json
      (find a series_id by keyword when you don't already know it)
```

`file_type=json` is required — the default is XML.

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
