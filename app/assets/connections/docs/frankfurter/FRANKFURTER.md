# Frankfurter

**Keyless** foreign-exchange reference rates from the European Central Bank — latest,
historical, and time-series. An **OPEN-DATA** venue: no candles or subscriptions — a
widget reads it with `ctx.data.http({ url })` only.

## Endpoints

```
GET https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR,GBP,JPY
GET https://api.frankfurter.dev/v1/2026-01-15?base=EUR                 (one historical day)
GET https://api.frankfurter.dev/v1/2026-01-01..2026-06-30?base=EUR&symbols=USD   (time series)
GET https://api.frankfurter.dev/v1/2026-01-01..?base=EUR&symbols=USD             (…to today)
GET https://api.frankfurter.dev/v1/currencies                          (code -> display name)
```

`symbols=` may also be written `to=` — both filter the returned currencies identically.

(The legacy host `api.frankfurter.app` is **not a second server**: verified 2026-08-07 it
answers `301` and redirects straight to `api.frankfurter.dev/v1/…`. The proxy follows that
one hop, so old-style URLs still work, but retrying there after a timeout gains you
nothing — prefer `api.frankfurter.dev/v1/` directly.)

## Response shapes

```json
// latest / single day:
{ "amount": 1, "base": "USD", "date": "2026-08-06", "rates": { "EUR": 0.86, "GBP": 0.75 } }

// time series — rates keyed BY DATE, each an object of currency -> rate:
{ "amount": 1, "base": "EUR", "start_date": "2026-01-02", "end_date": "2026-06-30",
  "rates": { "2026-01-02": { "USD": 1.09 }, "2026-01-03": { "USD": 1.10 } } }
```

For a chart, `Object.entries(data.rates)` the series and sort by date — the keys are
`YYYY-MM-DD` strings, so a lexicographic sort is a date sort.

## Conversion

`amount` multiplies through: `…/v1/latest?amount=250&base=USD&symbols=EUR` returns the
rates already multiplied (`rates.EUR` = what 250 USD is worth).

## Gotchas & limits

- **ECB reference rates**: one fixing per **business day** (~16:00 CET). No weekends, no
  holidays, no intraday movement — a "live FX ticker" needs a market venue instead; this
  is for reference conversion and daily-history charts.
- ~30 major currencies only (see `/v1/currencies`); **no crypto** — for crypto prices use a
  crypto venue's candles, not this.
- A series request spanning weekends simply omits the missing days — never assume
  consecutive dates.
- The returned `start_date` can be **earlier than the one you asked for**: the API reaches
  back to the last fixing on/before your start (verified 2026-08-07,
  `…/v1/2026-01-01..2026-01-10` answered `start_date: "2025-12-31"`). Read the dates from
  `Object.keys(rates)`, not from your own request.
- Keyless and unlimited for reasonable use; still pass `cacheSeconds: 300` — the data
  changes once a day, and 300 s is the maximum the proxy honours (larger values are
  clamped down to it).
