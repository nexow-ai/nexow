# ExchangeRate-API

Rates for 160 currencies, updated daily. Official API of exchangerate-api.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `latest` — All rates from a base currency.

```
GET https://open.er-api.com/v6/latest/{base}
```

- `base` (default `EUR`) — Base currency. e.g. `EUR`

```js
const res = await ctx.data.http({ url: `https://open.er-api.com/v6/latest/${encodeURIComponent('EUR')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "result": "success",
 "provider": "https://www.exchangerate-api.com",
 "documentation": "https://www.exchangerate-api.com/docs/free",
 "terms_of_use": "https://www.exchangerate-api.com/terms",
 "time_last_update_unix": 1796860952,
 "time_last_update_utc": "Thu, 10 Dec 2026 00:02:32 +0000",
 "time_next_update_unix": 1796948382,
 "time_next_update_utc": "Fri, 11 Dec 2026 00:19:42 +0000",
 "time_eol_unix": 0,
 "base_code": "EUR",
 "rates": {
  "EUR": 1,
  "AED": 3.995919,
  "AFN": 72.123239,
  "ALL": 89.69367,
  "AMD": 390.291492,
  "ANG": 1.947636,
  "AOA": 1040.311499,
  "ARS": 1767.492347,
  "AUD": 1.650073,
  "AWG": 1.947636,
  "AZN": 1.847506,
  "BAM": 1.95583,
  "BBD": 2.17613,
  "BDT": 135.54063
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
