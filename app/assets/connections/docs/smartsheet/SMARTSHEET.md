# Smartsheet

Smartsheet sheets and search. Official API of smartsheet.com.

**Keyed, read-only.** The user connects their own Smartsheet credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'smartsheet', path, params })` — `path` is the REST path on `https://api.smartsheet.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/2.0/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `sheets` — Your sheets.

```
GET /2.0/sheets
```

```js
const data = await ctx.data.venueGet({ provider: 'smartsheet', path: '/2.0/sheets' })
```

### `search` — Search everything.

```
GET /2.0/search?query={query}
```

- `query` (required) — Search text. e.g. `stock`

```js
const data = await ctx.data.venueGet({ provider: 'smartsheet', path: '/2.0/search', params: { query: 'stock' } })
```

### `sheet` — Rows of a sheet.

```
GET /2.0/sheets/{sheet_id}?pageSize=100
```

- `sheet_id` (required) — Sheet id. e.g. `4583173393803140`

```js
const data = await ctx.data.venueGet({ provider: 'smartsheet', path: '/2.0/sheets/4583173393803140', params: { pageSize: '100' } })
```

## Notes

- Credentials: API key. Get them at https://help.smartsheet.com/articles/2482389
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
