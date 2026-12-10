# Coda

Search your Coda docs and read the rows of a table. Official API of coda.io.

**Keyed, read-only.** The user connects their own Coda credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'coda', path, params })` — `path` is the REST path on `https://coda.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/apis/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `docs` — Search your docs.

```
GET /apis/v1/docs?query={query}
```

- `query` (default `''`) — Search text. e.g. `stock`

```js
const data = await ctx.data.venueGet({ provider: 'coda', path: '/apis/v1/docs', params: { query: 'stock' } })
```

### `rows` — Rows of a table.

```
GET /apis/v1/docs/{doc_id}/tables/{table}/rows?limit=100&useColumnNames=true
```

- `doc_id` (required) — Doc id. e.g. `AbCDeFGH`
- `table` (required) — Table name or id. e.g. `Inventario`

```js
const data = await ctx.data.venueGet({ provider: 'coda', path: '/apis/v1/docs/AbCDeFGH/tables/Inventario/rows', params: { limit: '100', useColumnNames: 'true' } })
```

## Notes

- Credentials: API key. Get them at https://coda.io/account
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
