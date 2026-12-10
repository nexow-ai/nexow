# Financial Modeling Prep

Quotes, financial statements and company profiles. Official API of financialmodelingprep.com.

**Keyed, read-only.** The user connects their own Financial Modeling Prep credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'fmp', path, params })` — `path` is the REST path on `https://financialmodelingprep.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/stable/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search symbols.

```
GET /stable/search-symbol?query={query}
```

- `query` (required) — Search text. e.g. `Santander`

```js
const data = await ctx.data.venueGet({ provider: 'fmp', path: '/stable/search-symbol', params: { query: 'Santander' } })
```

### `quote` — Live quote.

```
GET /stable/quote?symbol={symbol}
```

- `symbol` (required) — Symbol. e.g. `SAN.MC`

```js
const data = await ctx.data.venueGet({ provider: 'fmp', path: '/stable/quote', params: { symbol: 'SAN.MC' } })
```

### `profile` — Company profile.

```
GET /stable/profile?symbol={symbol}
```

- `symbol` (required) — Symbol. e.g. `ITX.MC`

```js
const data = await ctx.data.venueGet({ provider: 'fmp', path: '/stable/profile', params: { symbol: 'ITX.MC' } })
```

## Notes

- Credentials: API key. Get them at https://site.financialmodelingprep.com/developer/docs/dashboard
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
